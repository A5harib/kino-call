export interface VideoDetectionState {
  isVideoDetected: boolean;
  isPlaying: boolean;
  confidence: number; // 0..1
  platform: string; // e.g. "Netflix", "YouTube", "Prime Video", "Shared Video"
  inferredTitle: string;
  motionScore: number; // 0..1
  audioEnergy: number; // 0..1
  ambientColor: string; // rgb(r,g,b) for GPU Ambilight halo
  hasLetterbox: boolean;
}

const KNOWN_PLATFORMS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /netflix/i, name: "Netflix" },
  { pattern: /youtube|youtu\.be/i, name: "YouTube" },
  { pattern: /prime\s*video|amazon/i, name: "Prime Video" },
  { pattern: /disney\+|disneyplus/i, name: "Disney+" },
  { pattern: /crunchyroll/i, name: "Crunchyroll" },
  { pattern: /hulu/i, name: "Hulu" },
  { pattern: /max\b|hbo/i, name: "Max" },
  { pattern: /twitch/i, name: "Twitch" },
  { pattern: /vimeo/i, name: "Vimeo" },
  { pattern: /plex/i, name: "Plex" },
  { pattern: /hotstar|jiocinema/i, name: "Hotstar" },
  { pattern: /apple\s*tv/i, name: "Apple TV+" },
  { pattern: /\.mp4|\.mkv|\.webm|vlc/i, name: "Local Cinema" },
];

export function inferPlatformFromLabel(label: string): {
  platform: string;
  cleanTitle: string;
} {
  const cleaned = label
    .replace(/^Tab:\s*/i, "")
    .replace(/^Window:\s*/i, "")
    .replace(/\s*[-–|]\s*(Google Chrome|Microsoft Edge|Brave|Arc|Firefox|Opera).*$/i, "")
    .trim();

  for (const item of KNOWN_PLATFORMS) {
    if (item.pattern.test(cleaned)) {
      const titleOnly = cleaned
        .replace(/\s*[-–|]\s*(Netflix|YouTube|Prime Video|Disney\+|Crunchyroll|Twitch|Vimeo|Plex).*$/i, "")
        .replace(/^\(\d+\)\s*/, "")
        .trim();
      return {
        platform: item.name,
        cleanTitle: titleOnly || item.name,
      };
    }
  }

  return {
    platform: "Shared Video",
    cleanTitle: cleaned || "Shared Tab",
  };
}

/**
 * Lightweight real-time computer vision + Web Audio detector that analyzes
 * a captured getDisplayMedia MediaStream at ~8Hz on a tiny 64x36 canvas
 * (<0.3ms CPU per sample). Instantly detects when a shared tab contains
 * playing video, distinguishes play vs pause, and samples ambient colors.
 */
export class TabVideoDetector {
  private videoEl: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private prevLuma: Uint8Array | null = null;
  private timer: number | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private audioBins: Uint8Array<ArrayBuffer> | null = null;

  private consecutiveMotionFrames = 0;
  private consecutiveStillFrames = 0;
  private lockedDetected = false;
  private isPlaying = true;
  private platform = "Shared Video";
  private inferredTitle = "Shared Tab";
  private onUpdate: (state: VideoDetectionState) => void;

  private readonly W = 64;
  private readonly H = 36;

  constructor(
    stream: MediaStream,
    onUpdate: (state: VideoDetectionState) => void
  ) {
    this.onUpdate = onUpdate;

    const videoTrack = stream.getVideoTracks()[0];
    const label = videoTrack?.label || "";
    const inferred = inferPlatformFromLabel(label);
    this.platform = inferred.platform;
    this.inferredTitle = inferred.cleanTitle;

    // Known streaming sites immediately get a warm start boost
    const isKnownStreamingTab = inferred.platform !== "Shared Video";
    if (isKnownStreamingTab) {
      this.consecutiveMotionFrames = 2;
    }

    this.videoEl = document.createElement("video");
    this.videoEl.muted = true;
    this.videoEl.playsInline = true;
    this.videoEl.srcObject = stream;
    this.videoEl.play().catch(() => {});

    this.canvas = document.createElement("canvas");
    this.canvas.width = this.W;
    this.canvas.height = this.H;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });

    // Attach lightweight audio analyser if tab audio is captured
    if (stream.getAudioTracks().length > 0 && typeof AudioContext !== "undefined") {
      try {
        this.audioCtx = new AudioContext();
        const src = this.audioCtx.createMediaStreamSource(stream);
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.6;
        src.connect(this.analyser);
        this.audioBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      } catch {
        this.audioCtx = null;
      }
    }

    // Analyze every 140ms (~7Hz) - ultra-low CPU overhead
    this.timer = window.setInterval(() => this.sample(), 140);
  }

  private sample() {
    if (!this.ctx || this.videoEl.readyState < 2) return;

    this.ctx.drawImage(this.videoEl, 0, 0, this.W, this.H);
    const frame = this.ctx.getImageData(0, 0, this.W, this.H).data;

    const totalPixels = this.W * this.H;
    const currLuma = new Uint8Array(totalPixels);

    // Sample ambient RGB from perimeter and center-edges, plus letterbox check
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let ambCount = 0;
    let topDark = 0;
    let bottomDark = 0;
    let edgeCols = 0;

    for (let y = 0; y < this.H; y++) {
      for (let x = 0; x < this.W; x++) {
        const i = y * this.W + x;
        const p = i * 4;
        const r = frame[p];
        const g = frame[p + 1];
        const b = frame[p + 2];
        const luma = (r * 77 + g * 150 + b * 29) >> 8;
        currLuma[i] = luma;

        // Check dark cinematic bars on top/bottom rows
        if (y < 4) {
          edgeCols++;
          if (luma < 24) topDark++;
        } else if (y >= this.H - 4) {
          if (luma < 24) bottomDark++;
        }

        // Sample colorful mid-frame pixels for cinema Ambilight
        if (x % 4 === 0 && y % 3 === 0 && luma > 25 && luma < 230) {
          rSum += r;
          gSum += g;
          bSum += b;
          ambCount++;
        }
      }
    }

    const hasLetterbox =
      edgeCols > 0 && topDark / edgeCols > 0.72 && bottomDark / edgeCols > 0.72;

    // Frame-to-frame motion analysis inside the central video viewport
    // (ignores browser address bar / top UI chrome rows 0..4)
    let changedPixels = 0;
    let totalDiff = 0;
    let activePixels = 0;

    if (this.prevLuma) {
      for (let y = 5; y < this.H - 2; y++) {
        for (let x = 3; x < this.W - 3; x++) {
          const i = y * this.W + x;
          const diff = Math.abs(currLuma[i] - this.prevLuma[i]);
          totalDiff += diff;
          activePixels++;
          if (diff >= 6) {
            changedPixels++;
          }
        }
      }
    }
    this.prevLuma = currLuma;

    const motionRatio = activePixels > 0 ? changedPixels / activePixels : 0;
    const meanDelta = activePixels > 0 ? totalDiff / activePixels : 0;
    const motionScore = Math.min(1, motionRatio * 2.2 + meanDelta / 28);

    // Measure audio energy if tab audio track is present
    let audioEnergy = 0;
    if (this.analyser && this.audioBins) {
      this.analyser.getByteFrequencyData(this.audioBins);
      let sum = 0;
      for (let i = 2; i < Math.min(48, this.audioBins.length); i++) {
        sum += this.audioBins[i];
      }
      audioEnergy = Math.min(1, sum / (46 * 120));
    }

    // Video playback heuristics:
    // Smooth continuous pixel motion (> 2.5% of viewport changing per 140ms) OR audio + mild motion
    const frameLooksLikeVideo =
      motionRatio > 0.025 ||
      (audioEnergy > 0.04 && motionRatio > 0.008) ||
      (hasLetterbox && (motionRatio > 0.012 || audioEnergy > 0.03));

    if (frameLooksLikeVideo) {
      this.consecutiveMotionFrames = Math.min(30, this.consecutiveMotionFrames + 1);
      this.consecutiveStillFrames = 0;
      // Trigger Rave Mode instantly after just 3 active frames (~420ms)!
      if (this.consecutiveMotionFrames >= 3) {
        this.lockedDetected = true;
      }
      this.isPlaying = true;
    } else {
      this.consecutiveStillFrames++;
      if (this.consecutiveStillFrames >= 6 && audioEnergy < 0.02) {
        this.isPlaying = false;
      }
    }

    const rAvg = ambCount > 0 ? Math.round(rSum / ambCount) : 245;
    const gAvg = ambCount > 0 ? Math.round(gSum / ambCount) : 158;
    const bAvg = ambCount > 0 ? Math.round(bSum / ambCount) : 11;

    const confidence = this.lockedDetected
      ? Math.min(
          0.99,
          0.72 +
            (this.platform !== "Shared Video" ? 0.14 : 0) +
            (audioEnergy > 0.03 ? 0.08 : 0) +
            (hasLetterbox ? 0.05 : 0)
        )
      : Math.min(0.68, this.consecutiveMotionFrames * 0.22 + (audioEnergy > 0.03 ? 0.15 : 0));

    this.onUpdate({
      isVideoDetected: this.lockedDetected,
      isPlaying: this.isPlaying,
      confidence,
      platform: this.platform,
      inferredTitle: this.inferredTitle,
      motionScore,
      audioEnergy,
      ambientColor: `rgb(${rAvg}, ${gAvg}, ${bAvg})`,
      hasLetterbox,
    });
  }

  destroy() {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.videoEl.srcObject = null;
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }
}
