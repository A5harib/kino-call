import {
  matchTranscriptToSubtitles,
  type SubtitleCue,
} from "./subtitleParser";

export type VoiceSyncStatus =
  | "idle"
  | "loading"
  | "listening"
  | "syncing"
  | "locked"
  | "error";

export interface VoiceSyncUpdate {
  status: VoiceSyncStatus;
  progress: number; // 0..100 model load progress
  device: "webgpu" | "wasm";
  message: string;
  heardText: string;
  matchedCueText: string;
  estimatedTime: number | null;
  confidence: number;
  inferenceMs: number;
  liveCaption: string;
}

const TARGET_SAMPLE_RATE = 16000;
const WINDOW_SECONDS = 4.2;
const TARGET_SAMPLES = Math.floor(TARGET_SAMPLE_RATE * WINDOW_SECONDS);

function downsampleTo16k(
  input: Float32Array,
  inputRate: number
): Float32Array {
  if (inputRate === TARGET_SAMPLE_RATE) return input;
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLength = Math.floor(input.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

/**
 * Runs a tiny quantized Whisper-Tiny.en ONNX voice model inside a Web Worker,
 * tapping the shared movie/tab MediaStream audio via Web Audio API.
 * Detects spoken movie dialogue (VAD), transcribes a 4.2s window off-thread,
 * and fuzzy-locks the loaded subtitle file to the exact live playback timestamp.
 */
export class VoiceSubtitleSyncEngine {
  private worker: Worker | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;

  private ringBuffer: Float32Array = new Float32Array(TARGET_SAMPLES);
  private writeOffset = 0;
  private filledSamples = 0;

  private cues: SubtitleCue[] = [];
  private hintTimeGetter: () => number;
  private onUpdate: (update: VoiceSyncUpdate) => void;
  private onTimeLock: (
    estimatedTime: number,
    confidence: number,
    heardText: string,
    matchedText: string
  ) => void;

  private active = false;
  private modelReady = false;
  private inFlight = false;
  private lastDispatchAt = 0;
  private captureTimer: number | null = null;
  private speechEnergyAccum = 0;
  private speechFrames = 0;

  private state: VoiceSyncUpdate = {
    status: "idle",
    progress: 0,
    device: "wasm",
    message: "Voice sync off",
    heardText: "",
    matchedCueText: "",
    estimatedTime: null,
    confidence: 0,
    inferenceMs: 0,
    liveCaption: "",
  };

  constructor(options: {
    getHintTime: () => number;
    onUpdate: (update: VoiceSyncUpdate) => void;
    onTimeLock: (
      estimatedTime: number,
      confidence: number,
      heardText: string,
      matchedText: string
    ) => void;
  }) {
    this.hintTimeGetter = options.getHintTime;
    this.onUpdate = options.onUpdate;
    this.onTimeLock = options.onTimeLock;
  }

  private emit(patch: Partial<VoiceSyncUpdate>) {
    this.state = { ...this.state, ...patch };
    this.onUpdate(this.state);
  }

  setCues(cues: SubtitleCue[]) {
    this.cues = cues;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(
      new URL("../workers/voiceSync.worker.ts", import.meta.url),
      { type: "module" }
    );

    this.worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as Record<string, unknown>;
      if (!msg || !msg.type) return;

      if (msg.type === "status") {
        this.emit({
          status: (msg.status as VoiceSyncStatus) || "loading",
          device: (msg.device as "webgpu" | "wasm") || "wasm",
          progress: (msg.progress as number) ?? this.state.progress,
          message: (msg.message as string) || "Loading voice model...",
        });
      } else if (msg.type === "progress") {
        this.emit({
          status: "loading",
          progress: (msg.progress as number) ?? this.state.progress,
          device: (msg.device as "webgpu" | "wasm") || this.state.device,
          message: `Downloading tiny voice model (${msg.progress}%)`,
        });
      } else if (msg.type === "ready") {
        this.modelReady = true;
        this.emit({
          status: this.active ? "listening" : "idle",
          progress: 100,
          device: (msg.device as "webgpu" | "wasm") || "wasm",
          message: this.active
            ? "Listening for movie dialogue..."
            : "Voice model cached & ready",
        });
      } else if (msg.type === "transcript") {
        this.inFlight = false;
        const text = String(msg.text || "")
          .replace(/\[BLANK_AUDIO\]/gi, "")
          .replace(/\(.*?\)/g, "")
          .trim();
        const inferenceMs = Number(msg.inferenceMs || 0);
        const capturedAt = Number(msg.capturedAt || Date.now());
        const durationSeconds = Number(msg.durationSeconds || WINDOW_SECONDS);
        const latencySec = (Date.now() - capturedAt) / 1000;

        if (!text || text.length < 4) {
          this.emit({
            status: this.state.confidence > 0.45 ? "locked" : "listening",
            inferenceMs,
            message: "Waiting for clear dialogue...",
          });
          return;
        }

        // If subtitles are loaded, align transcript against SRT cues
        if (this.cues.length > 0) {
          const match = matchTranscriptToSubtitles(text, this.cues, {
            hintTime: this.hintTimeGetter(),
            snippetDurationSeconds: durationSeconds,
          });

          if (match) {
            const compensatedTime = match.estimatedTime + latencySec;
            this.onTimeLock(
              compensatedTime,
              match.confidence,
              text,
              match.cue.text
            );
            this.emit({
              status: "locked",
              heardText: text,
              matchedCueText: match.cue.text,
              estimatedTime: compensatedTime,
              confidence: match.confidence,
              inferenceMs,
              liveCaption: text,
              message: `Locked (${Math.round(match.confidence * 100)}% match · ${inferenceMs}ms)`,
            });
          } else {
            this.emit({
              status: this.state.confidence > 0.45 ? "locked" : "listening",
              heardText: text,
              inferenceMs,
              liveCaption: text,
              message: `Heard "${text.slice(0, 38)}..." · scanning cues`,
            });
          }
        } else {
          // Live AI auto-captions fallback when no subtitle file is loaded
          this.emit({
            status: "locked",
            heardText: text,
            liveCaption: text,
            inferenceMs,
            confidence: 0.9,
            message: `Live AI Captions (${inferenceMs}ms)`,
          });
        }
      } else if (msg.type === "error") {
        this.inFlight = false;
        this.emit({
          status: "error",
          message: String(msg.message || "Voice model error"),
        });
      }
    };

    return this.worker;
  }

  /**
   * Preloads the tiny Whisper model into browser cache without attaching audio yet.
   */
  preload() {
    if (typeof window === "undefined") return;
    const worker = this.ensureWorker();
    worker.postMessage({ type: "init" });
  }

  start(stream: MediaStream) {
    this.stopAudio();

    if (stream.getAudioTracks().length === 0) {
      this.emit({
        status: "error",
        message: "Shared tab has no audio track. Re-share with 'Share tab audio' checked.",
      });
      return;
    }

    this.active = true;
    const worker = this.ensureWorker();
    if (!this.modelReady) {
      worker.postMessage({ type: "init" });
    } else {
      this.emit({
        status: "listening",
        message: "Listening for movie dialogue...",
      });
    }

    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.audioCtx = new Ctx();
      const audioOnly = new MediaStream(stream.getAudioTracks());
      this.sourceNode = this.audioCtx.createMediaStreamSource(audioOnly);

      // ScriptProcessorNode runs reliably across all browsers without needing separate AudioWorklet public files
      this.processorNode = this.audioCtx.createScriptProcessor(4096, 1, 1);
      this.silentGain = this.audioCtx.createGain();
      this.silentGain.gain.value = 0;

      const sampleRate = this.audioCtx.sampleRate;
      this.writeOffset = 0;
      this.filledSamples = 0;
      this.speechEnergyAccum = 0;
      this.speechFrames = 0;

      this.processorNode.onaudioprocess = (ev) => {
        if (!this.active) return;
        const input = ev.inputBuffer.getChannelData(0);

        // Compute quick RMS for lightweight VAD
        let sumSq = 0;
        for (let i = 0; i < input.length; i += 4) {
          sumSq += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSq / (input.length / 4));
        this.speechEnergyAccum += rms;
        this.speechFrames++;

        const down = downsampleTo16k(input, sampleRate);
        for (let i = 0; i < down.length; i++) {
          this.ringBuffer[this.writeOffset] = down[i];
          this.writeOffset = (this.writeOffset + 1) % TARGET_SAMPLES;
        }
        this.filledSamples = Math.min(
          TARGET_SAMPLES,
          this.filledSamples + down.length
        );
      };

      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.silentGain);
      this.silentGain.connect(this.audioCtx.destination);

      // Evaluate speech buffer every 2.2s; dispatch when dialogue energy is present
      this.captureTimer = window.setInterval(() => this.maybeDispatch(), 2200);
    } catch (err) {
      this.emit({
        status: "error",
        message:
          err instanceof Error ? err.message : "Could not tap stream audio",
      });
    }
  }

  /**
   * Forces an immediate voice-sync pass on the current ring buffer
   * (useful right after seeking or clicking "Sync Now").
   */
  triggerImmediateSync() {
    this.lastDispatchAt = 0;
    this.maybeDispatch(true);
  }

  private maybeDispatch(force = false) {
    if (!this.active || !this.modelReady || this.inFlight || !this.worker) {
      return;
    }

    const now = Date.now();
    // After initial lock, check less often (every 10s) to keep CPU near zero;
    // before lock, check every 4.5s for fast lock-on!
    const cooldownMs = this.state.confidence >= 0.55 && this.cues.length > 0 ? 10000 : 4500;
    if (!force && now - this.lastDispatchAt < cooldownMs) return;
    if (this.filledSamples < TARGET_SAMPLE_RATE * 2.5) return;

    const avgRms =
      this.speechFrames > 0 ? this.speechEnergyAccum / this.speechFrames : 0;
    this.speechEnergyAccum = 0;
    this.speechFrames = 0;

    // Skip near-silent segments so we don't waste inference cycles
    if (!force && avgRms < 0.008) return;

    // Extract chronological audio from ring buffer
    const ordered = new Float32Array(this.filledSamples);
    if (this.filledSamples < TARGET_SAMPLES) {
      ordered.set(this.ringBuffer.subarray(0, this.filledSamples));
    } else {
      const tailLen = TARGET_SAMPLES - this.writeOffset;
      ordered.set(this.ringBuffer.subarray(this.writeOffset), 0);
      ordered.set(this.ringBuffer.subarray(0, this.writeOffset), tailLen);
    }

    this.inFlight = true;
    this.lastDispatchAt = now;
    this.emit({
      status: "syncing",
      message: "Matching movie voice to subtitles...",
    });

    this.worker.postMessage(
      {
        type: "transcribe",
        id: `tr-${now}`,
        audio: ordered,
        capturedAt: now,
        durationSeconds: ordered.length / TARGET_SAMPLE_RATE,
      },
      [ordered.buffer]
    );
  }

  private stopAudio() {
    if (this.captureTimer !== null) {
      clearInterval(this.captureTimer);
      this.captureTimer = null;
    }
    try {
      this.sourceNode?.disconnect();
      this.processorNode?.disconnect();
      this.silentGain?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    this.processorNode = null;
    this.silentGain = null;
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  stop() {
    this.active = false;
    this.inFlight = false;
    this.stopAudio();
    this.emit({
      status: "idle",
      message: "Voice sync paused",
    });
  }

  destroy() {
    this.stop();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
