/// <reference lib="webworker" />

import { pipeline, env, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";

// Configure browser-only caching and prevent local filesystem lookups
env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_ID = "onnx-community/whisper-tiny.en";

let transcriber: AutomaticSpeechRecognitionPipeline | null = null;
let loadingPromise: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let activeDevice: "webgpu" | "wasm" = "wasm";

async function detectPreferredDevice(): Promise<"webgpu" | "wasm"> {
  try {
    const nav = self.navigator as Navigator & {
      gpu?: { requestAdapter: () => Promise<unknown | null> };
    };
    if (nav?.gpu) {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) return "webgpu";
    }
  } catch {
    // Fallback to WASM
  }
  return "wasm";
}

async function ensureModel(): Promise<AutomaticSpeechRecognitionPipeline> {
  if (transcriber) return transcriber;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    activeDevice = await detectPreferredDevice();
    self.postMessage({
      type: "status",
      status: "loading",
      device: activeDevice,
      progress: 5,
      message: `Loading tiny voice model (${activeDevice.toUpperCase()})...`,
    });

    const fileProgress = new Map<string, number>();
    let maxReported = 5;

    const createPipe = async (device: "webgpu" | "wasm") => {
      const loader = await pipeline(
        "automatic-speech-recognition",
        MODEL_ID,
        {
          device,
          dtype: device === "webgpu" ? "fp32" : "q8",
          progress_callback: (info: {
            status?: string;
            progress?: number;
            file?: string;
          }) => {
            if (typeof info.progress === "number" && info.file) {
              fileProgress.set(info.file, info.progress);
              const vals = Array.from(fileProgress.values());
              const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
              const smooth = Math.max(maxReported, Math.min(99, Math.round(avg)));
              maxReported = smooth;
              self.postMessage({
                type: "progress",
                progress: smooth,
                file: info.file,
                device,
              });
            }
          },
        }
      );
      return loader;
    };

    try {
      transcriber = await createPipe(activeDevice);
    } catch {
      // Fallback cleanly to WASM if WebGPU shader compilation fails on a driver
      activeDevice = "wasm";
      self.postMessage({
        type: "status",
        status: "loading",
        device: "wasm",
        progress: 10,
        message: "Switching to WASM SIMD voice engine...",
      });
      transcriber = await createPipe("wasm");
    }

    self.postMessage({
      type: "ready",
      device: activeDevice,
      model: MODEL_ID,
    });
    return transcriber;
  })();

  return loadingPromise;
}

self.addEventListener("message", async (event: MessageEvent) => {
  const msg = event.data as
    | { type: "init" }
    | {
        type: "transcribe";
        id: string;
        audio: Float32Array;
        capturedAt: number;
        durationSeconds: number;
      };

  if (!msg || !msg.type) return;

  if (msg.type === "init") {
    try {
      await ensureModel();
    } catch (err) {
      self.postMessage({
        type: "error",
        message:
          err instanceof Error ? err.message : "Failed to initialize voice model",
      });
    }
    return;
  }

  if (msg.type === "transcribe") {
    try {
      const pipe = await ensureModel();
      const t0 = performance.now();
      const output = await pipe(msg.audio, {
        chunk_length_s: 10,
        stride_length_s: 2,
        return_timestamps: false,
      });
      const elapsedMs = Math.round(performance.now() - t0);
      const text = Array.isArray(output)
        ? output.map((o) => o.text || "").join(" ").trim()
        : (output.text || "").trim();

      self.postMessage({
        type: "transcript",
        id: msg.id,
        text,
        capturedAt: msg.capturedAt,
        durationSeconds: msg.durationSeconds,
        inferenceMs: elapsedMs,
        device: activeDevice,
      });
    } catch (err) {
      self.postMessage({
        type: "error",
        id: msg.id,
        message:
          err instanceof Error ? err.message : "Voice transcription failed",
      });
    }
  }
});
