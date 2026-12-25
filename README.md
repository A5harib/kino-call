# Kino

Direct peer-to-peer 60fps video calling built for watching movies, YouTube, and Netflix together.

## What it does

- **Direct P2P WebRTC mesh**: Zero SFU transcoding hops, Opus 128kbps stereo SDP tuning, and `maintain-framerate` 60fps / 7.5 Mbps cinema streams with live `getStats()` latency and bitrate telemetry.
- **Instant tab video detection and Rave mode**: Sharing a Netflix, YouTube, Prime Video, or Disney+ tab triggers a 64x36 motion and audio detector (~420ms) that automatically flips the room into theatre layout with Ambilight glow, synced playback controls, and floating reactions.
- **Dual cinema audio mixer**: Independent movie volume (0-200% Web Audio gain boost) and voice call volume, with automatic voice ducking when friends talk.
- **Online subtitle directories**: Search movies and TV series via Cinemeta and OpenSubtitles v3 directly inside the call, or drop a local `.srt`, `.vtt`, or `.ass` file to sync to every participant.
- **On-device voice subtitle sync**: Runs quantized `onnx-community/whisper-tiny.en` inside a dedicated Web Worker (WebGPU with WASM fallback) to listen to movie dialogue and lock subtitles to the live playback clock without dropping call frames.
- **Optional Tab Remote Bridge extension**: Downloadable in one click from `/api/extension` to pass remote play, pause, seek, and volume commands directly to a shared Netflix or YouTube `<video>` element.

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.
