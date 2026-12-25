/**
 * Web Audio Cinema Mixer:
 * - Routes movie / shared-tab MediaStream audio through a GainNode (0..2.0 boost)
 *   + subtle cinema DynamicsCompressor so whispers stay audible and explosions don't clip.
 * - Tracks voice activity across mic/peer audio streams to perform smooth Auto-Ducking
 *   (dips movie volume by ~40% while a friend talks, smoothly restores 600ms after silence).
 */
export class CinemaAudioMixer {
  private ctx: AudioContext | null = null;
  private mediaSource: MediaStreamAudioSourceNode | null = null;
  private mediaGain: GainNode | null = null;
  private duckGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;

  private movieVolume = 0.85;
  private movieMuted = false;
  private autoDuckEnabled = true;
  private isDucking = false;
  private duckReleaseTimer: number | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctx) return null;
      this.ctx = new Ctx({ latencyHint: "interactive" });
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  attachMovieStream(stream: MediaStream | null) {
    this.detachMovieStream();
    if (!stream || stream.getAudioTracks().length === 0) return;

    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const audioOnly = new MediaStream(stream.getAudioTracks());
      this.mediaSource = ctx.createMediaStreamSource(audioOnly);
      this.mediaGain = ctx.createGain();
      this.duckGain = ctx.createGain();
      this.compressor = ctx.createDynamicsCompressor();

      // Gentle cinema dialogue leveling
      this.compressor.threshold.value = -16;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 3;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.2;

      this.mediaGain.gain.value = this.movieMuted ? 0 : this.movieVolume;
      this.duckGain.gain.value = 1.0;

      this.mediaSource.connect(this.mediaGain);
      this.mediaGain.connect(this.duckGain);
      this.duckGain.connect(this.compressor);
      this.compressor.connect(ctx.destination);
    } catch {
      // Fallback: browser video element handles playback if Web Audio fails
    }
  }

  detachMovieStream() {
    try {
      this.mediaSource?.disconnect();
      this.mediaGain?.disconnect();
      this.duckGain?.disconnect();
      this.compressor?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    this.mediaSource = null;
    this.mediaGain = null;
    this.duckGain = null;
    this.compressor = null;
  }

  setMovieVolume(volume: number) {
    this.movieVolume = Math.max(0, Math.min(2.0, volume));
    if (this.mediaGain && this.ctx) {
      const target = this.movieMuted ? 0 : this.movieVolume;
      this.mediaGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03);
    }
  }

  setMovieMuted(muted: boolean) {
    this.movieMuted = muted;
    if (this.mediaGain && this.ctx) {
      const target = muted ? 0 : this.movieVolume;
      this.mediaGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
    }
  }

  setAutoDuck(enabled: boolean) {
    this.autoDuckEnabled = enabled;
    if (!enabled && this.duckGain && this.ctx) {
      this.isDucking = false;
      this.duckGain.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.08);
    }
  }

  /**
   * Call when any participant (local or remote) is actively speaking.
   */
  notifyVoiceActivity(speaking: boolean) {
    if (!this.autoDuckEnabled || !this.duckGain || !this.ctx) return;

    if (speaking) {
      if (this.duckReleaseTimer !== null) {
        clearTimeout(this.duckReleaseTimer);
        this.duckReleaseTimer = null;
      }
      if (!this.isDucking) {
        this.isDucking = true;
        this.duckGain.gain.setTargetAtTime(0.45, this.ctx.currentTime, 0.05);
      }
    } else if (this.isDucking && this.duckReleaseTimer === null) {
      this.duckReleaseTimer = window.setTimeout(() => {
        this.isDucking = false;
        this.duckReleaseTimer = null;
        if (this.duckGain && this.ctx) {
          this.duckGain.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.16);
        }
      }, 650);
    }
  }

  resume() {
    this.ctx?.resume().catch(() => {});
  }

  destroy() {
    if (this.duckReleaseTimer !== null) {
      clearTimeout(this.duckReleaseTimer);
    }
    this.detachMovieStream();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

/**
 * Lightweight voice activity monitor for a MediaStream (mic or remote peer)
 * returning a normalized RMS level (0..1) and boolean speaking flag.
 */
export class VoiceActivityMeter {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private timer: number | null = null;

  constructor(
    stream: MediaStream,
    onLevel: (level: number, speaking: boolean) => void
  ) {
    if (
      typeof window === "undefined" ||
      stream.getAudioTracks().length === 0
    ) {
      return;
    }

    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new Ctx();
      const src = this.ctx.createMediaStreamSource(
        new MediaStream(stream.getAudioTracks())
      );
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.5;
      src.connect(this.analyser);
      this.data = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

      this.timer = window.setInterval(() => {
        if (!this.analyser || !this.data) return;
        this.analyser.getByteTimeDomainData(this.data);
        let sumSq = 0;
        for (let i = 0; i < this.data.length; i++) {
          const v = (this.data[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / this.data.length);
        const level = Math.min(1, rms * 5.5);
        onLevel(level, level > 0.14);
      }, 90);
    } catch {
      // ignore audio meter errors
    }
  }

  destroy() {
    if (this.timer !== null) clearInterval(this.timer);
    if (this.ctx) this.ctx.close().catch(() => {});
  }
}
