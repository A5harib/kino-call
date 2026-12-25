"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Captions,
  Cpu,
  Download,
  Film,
  Mic,
  MonitorPlay,
  Radio,
  Sparkles,
  Volume2,
  Zap,
} from "lucide-react";

function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let partA = "";
  let partB = "";
  for (let i = 0; i < 4; i++) {
    partA += chars[Math.floor(Math.random() * chars.length)];
    partB += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${partA}-${partB}`;
}

export default function HomePage() {
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [youtubeQuickUrl, setYoutubeQuickUrl] = useState("");
  const [capabilities, setCapabilities] = useState({
    webrtc: true,
    webgpu: false,
    displayCapture: true,
  });

  useEffect(() => {
    let active = true;
    const probe = async () => {
      const saved = window.localStorage.getItem("kino_display_name");
      let hasWebGpu = false;
      try {
        const nav = navigator as Navigator & {
          gpu?: { requestAdapter: () => Promise<unknown | null> };
        };
        if (nav.gpu) {
          hasWebGpu = Boolean(await nav.gpu.requestAdapter());
        }
      } catch {
        hasWebGpu = false;
      }
      if (!active) return;
      if (saved) setDisplayName(saved);
      setCapabilities({
        webrtc: typeof RTCPeerConnection !== "undefined",
        webgpu: hasWebGpu,
        displayCapture: Boolean(navigator.mediaDevices?.getDisplayMedia),
      });
    };
    probe();
    return () => {
      active = false;
    };
  }, []);

  const persistName = () => {
    const clean = displayName.trim();
    if (clean) {
      window.localStorage.setItem("kino_display_name", clean);
    }
  };

  const handleCreateRoom = (extraQuery = "") => {
    persistName();
    const code = generateRoomCode();
    router.push(`/room/${code}${extraQuery}`);
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode
      .trim()
      .toUpperCase()
      .replace(/^.*\/ROOM\//i, "")
      .replace(/[^A-Z0-9-]/g, "");
    if (!cleaned) return;
    persistName();
    router.push(`/room/${cleaned}`);
  };

  const handleQuickYoutube = (e: React.FormEvent) => {
    e.preventDefault();
    if (!youtubeQuickUrl.trim()) return;
    handleCreateRoom(`?yt=${encodeURIComponent(youtubeQuickUrl.trim())}`);
  };

  return (
    <div className="min-h-screen cinema-grain flex flex-col">
      {/* Top Navigation Bar */}
      <header className="w-full border-b border-white/[0.07] bg-[#08090B]/80 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-amber-500 text-[#08090B] flex items-center justify-center font-extrabold tracking-tight shadow-[0_0_24px_rgba(245,158,11,0.35)]">
              <Film className="w-4 h-4 stroke-[2.5]" />
            </div>
            <span
              className="text-lg font-extrabold tracking-[0.14em] uppercase"
              style={{ fontFamily: "var(--font-display)" }}
            >
              KINO
            </span>
            <span className="hidden sm:inline-block text-[11px] font-mono text-amber-400/90 border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 rounded-full">
              P2P · 60FPS
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 text-xs font-mono text-zinc-400">
            <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.03] border border-white/[0.07]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  capabilities.webrtc ? "bg-emerald-400" : "bg-red-400"
                }`}
              />
              WebRTC
            </span>
            <span className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.03] border border-white/[0.07]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  capabilities.webgpu ? "bg-emerald-400" : "bg-amber-400"
                }`}
              />
              {capabilities.webgpu ? "WebGPU Voice" : "WASM Voice"}
            </span>
            <a
              href="/api/extension"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-zinc-200 transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              <span>Tab Bridge</span>
            </a>
          </div>
        </div>
      </header>

      {/* Main Hero */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-5 py-12 sm:py-16 flex flex-col justify-center">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
          {/* Left Column: Editorial Headline + Instant Controls */}
          <section className="lg:col-span-7 space-y-7 animate-rise">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-white/[0.1] bg-white/[0.03] text-xs font-mono text-zinc-300">
              <Radio className="w-3.5 h-3.5 text-emerald-400" />
              <span>Direct peer-to-peer mesh · No account required</span>
            </div>

            <div className="space-y-4">
              <h1
                className="text-4xl sm:text-5xl lg:text-[3.5rem] font-extrabold tracking-tight leading-[1.05] text-white"
                style={{ fontFamily: "var(--font-display)" }}
              >
                Watch movies in a call built for 60fps.
              </h1>
              <p className="text-base sm:text-lg text-zinc-400 max-w-xl leading-relaxed">
                Share a Netflix, YouTube, or movie tab and Kino detects the
                video inside in under half a second. The room flips straight
                into synced Rave theatre mode with remote play and pause, dual
                audio mixing, online subtitles, and on-device voice sync.
              </p>
            </div>

            {/* Identity + Room Launch Card */}
            <div className="p-5 sm:p-6 rounded-2xl bg-[#101216] border border-white/[0.09] space-y-4 shadow-[0_24px_60px_rgba(0,0,0,0.55)]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="display-name"
                    className="block text-xs font-mono uppercase tracking-wider text-zinc-400 mb-1.5"
                  >
                    Your name
                  </label>
                  <input
                    id="display-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex"
                    maxLength={28}
                    className="w-full h-11 px-3.5 rounded-xl bg-[#08090B] border border-white/[0.1] text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-amber-500/70 transition-colors"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => handleCreateRoom()}
                    className="w-full h-11 px-5 rounded-xl bg-amber-500 hover:bg-amber-400 active:scale-[0.99] text-[#08090B] font-semibold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer shadow-[0_0_28px_rgba(245,158,11,0.28)]"
                  >
                    <Zap className="w-4 h-4 fill-current" />
                    <span>Start instant room</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-white/[0.06]">
                <form onSubmit={handleJoinRoom} className="flex gap-2">
                  <label htmlFor="join-code" className="sr-only">
                    Room code
                  </label>
                  <input
                    id="join-code"
                    type="text"
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value)}
                    placeholder="Join code (e.g. KINO-4920)"
                    className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-[#08090B] border border-white/[0.1] text-sm font-mono uppercase text-white placeholder:text-zinc-600 placeholder:normal-case focus:outline-none focus:border-white/30"
                  />
                  <button
                    type="submit"
                    className="h-10 px-4 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-sm font-medium text-white transition-colors cursor-pointer"
                  >
                    Join
                  </button>
                </form>

                <form onSubmit={handleQuickYoutube} className="flex gap-2">
                  <label htmlFor="yt-url" className="sr-only">
                    YouTube link
                  </label>
                  <input
                    id="yt-url"
                    type="url"
                    value={youtubeQuickUrl}
                    onChange={(e) => setYoutubeQuickUrl(e.target.value)}
                    placeholder="Or paste YouTube URL..."
                    className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-[#08090B] border border-white/[0.1] text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-white/30"
                  />
                  <button
                    type="submit"
                    className="h-10 px-3.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.1] text-sm font-medium text-amber-400 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Watch
                  </button>
                </form>
              </div>
            </div>
          </section>

          {/* Right Column: Projection Booth Architecture Card */}
          <aside className="lg:col-span-5 space-y-3 animate-rise">
            <div className="p-5 rounded-2xl bg-[#101216] border border-white/[0.08] space-y-4">
              <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
                <span className="text-xs font-mono uppercase tracking-wider text-zinc-400">
                  Engine stack
                </span>
                <span className="text-xs font-mono text-emerald-400">
                  Zero SFU transcode hops
                </span>
              </div>

              <div className="space-y-3.5">
                <article className="flex gap-3.5">
                  <div className="w-9 h-9 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0">
                    <MonitorPlay className="w-4 h-4 text-amber-400" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Instant tab video detection
                    </h2>
                    <p className="text-xs text-zinc-400 leading-relaxed mt-0.5">
                      Downsampled 64x36 motion and audio analysis spots video in
                      shared Netflix, YouTube, or Prime tabs in ~420ms and flips
                      into Rave theatre layout automatically.
                    </p>
                  </div>
                </article>

                <article className="flex gap-3.5">
                  <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center shrink-0">
                    <Cpu className="w-4 h-4 text-emerald-400" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      On-device voice subtitle sync
                    </h2>
                    <p className="text-xs text-zinc-400 leading-relaxed mt-0.5">
                      Runs quantized whisper-tiny.en in a dedicated Web Worker
                      over WebGPU or WASM. Listens to movie speech and locks
                      downloaded subtitles to the live tab clock.
                    </p>
                  </div>
                </article>

                <article className="flex gap-3.5">
                  <div className="w-9 h-9 rounded-lg bg-white/[0.05] border border-white/[0.1] flex items-center justify-center shrink-0">
                    <Captions className="w-4 h-4 text-zinc-200" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Online subtitle directories
                    </h2>
                    <p className="text-xs text-zinc-400 leading-relaxed mt-0.5">
                      Search movies and TV episodes from Cinemeta and
                      OpenSubtitles v3 directly inside the call, or drop a local
                      .srt or .vtt file to sync to every peer.
                    </p>
                  </div>
                </article>

                <article className="flex gap-3.5">
                  <div className="w-9 h-9 rounded-lg bg-white/[0.05] border border-white/[0.1] flex items-center justify-center shrink-0">
                    <Volume2 className="w-4 h-4 text-zinc-200" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Cinema audio mixer and auto-duck
                    </h2>
                    <p className="text-xs text-zinc-400 leading-relaxed mt-0.5">
                      Opus 128kbps stereo for movies with 0-200% Web Audio boost
                      and automatic voice ducking so friends stay clear over
                      action scenes.
                    </p>
                  </div>
                </article>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#101216]/70 border border-white/[0.07] flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                <p className="text-xs text-zinc-400 truncate">
                  Want real Netflix tab play, pause, and seek from the call?
                </p>
              </div>
              <a
                href="/api/extension"
                className="text-xs font-mono text-amber-400 hover:text-amber-300 shrink-0 underline underline-offset-4"
              >
                Get extension
              </a>
            </div>
          </aside>
        </div>

        {/* Bottom Spec Metrics Bar */}
        <section
          aria-label="Technical specs"
          className="mt-14 pt-8 border-t border-white/[0.07] grid grid-cols-2 sm:grid-cols-4 gap-6"
        >
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-zinc-500">
              Video ceiling
            </p>
            <p className="text-xl font-mono font-semibold text-white mt-1">
              1080p · 60fps
            </p>
          </div>
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-zinc-500">
              Cinema bitrate
            </p>
            <p className="text-xl font-mono font-semibold text-white mt-1">
              7.5 Mbps P2P
            </p>
          </div>
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-zinc-500">
              Voice model
            </p>
            <p className="text-xl font-mono font-semibold text-white mt-1">
              Whisper-Tiny
            </p>
          </div>
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-zinc-500">
              Audio codec
            </p>
            <p className="text-xl font-mono font-semibold text-white mt-1 flex items-center gap-2">
              <Mic className="w-4 h-4 text-emerald-400" />
              Opus 128k
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
