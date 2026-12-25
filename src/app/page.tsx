"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";

function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let a = "";
  let b = "";
  for (let i = 0; i < 4; i++) {
    a += chars[Math.floor(Math.random() * chars.length)];
    b += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${a}-${b}`;
}

export default function HomePage() {
  const router = useRouter();
  const [displayName, setDisplayName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [showYoutubeInput, setShowYoutubeInput] = useState(false);
  const [youtubeUrl, setYoutubeUrl] = useState("");

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      const saved = window.localStorage.getItem("kino_display_name");
      if (saved) setDisplayName(saved);
    });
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

  const handleStartRoom = (extraQuery = "") => {
    persistName();
    router.push(`/room/${generateRoomCode()}${extraQuery}`);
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

  const handleYoutubeLaunch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!youtubeUrl.trim()) return;
    handleStartRoom(`?yt=${encodeURIComponent(youtubeUrl.trim())}`);
  };

  return (
    <div className="min-h-screen screening-room-bg flex flex-col justify-between px-6 sm:px-10">
      {/* Minimal Header */}
      <header className="w-full max-w-5xl mx-auto h-20 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="w-2 h-2 rounded-full bg-amber-400" aria-hidden="true" />
          <span className="text-[15px] font-medium tracking-[0.18em] uppercase text-[#F4F1EA]">
            Kino
          </span>
        </div>

        <a
          href="/api/extension"
          className="text-sm text-[#9C9890] hover:text-[#F4F1EA] transition-colors"
        >
          Tab bridge extension
        </a>
      </header>

      {/* Single Calm Focal Stage */}
      <main className="w-full max-w-2xl mx-auto py-12 flex flex-col items-center text-center animate-quiet">
        <h1
          className="text-5xl sm:text-7xl tracking-[-0.02em] leading-[1.04] text-[#F4F1EA] font-normal"
          style={{ fontFamily: "var(--font-display)" }}
        >
          A screening room
          <br />
          <span className="italic text-[#E8DFCE]">for your calls.</span>
        </h1>

        <p className="mt-5 text-base sm:text-[17px] text-[#9C9890] max-w-md text-balance leading-relaxed">
          Watch Netflix, YouTube, or local movies at 60fps. Share a tab and Kino
          handles playback, volume, and voice-synced subtitles.
        </p>

        {/* Primary Action Row */}
        <div className="mt-10 w-full max-w-xl flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <button
            type="button"
            onClick={() => handleStartRoom()}
            className="h-12 px-6 rounded-full bg-[#F4F1EA] hover:bg-white active:scale-[0.99] text-[#09090B] font-medium text-sm inline-flex items-center justify-center gap-2 transition-all cursor-pointer shrink-0"
          >
            <span>Start a room</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <form
            onSubmit={handleJoinRoom}
            className="flex-1 h-12 p-1.5 pl-4 rounded-full bg-[#111114] border border-white/[0.1] focus-within:border-white/[0.26] flex items-center gap-2 transition-colors"
          >
            <label htmlFor="room-code" className="sr-only">
              Room code
            </label>
            <input
              id="room-code"
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="Enter room code"
              className="flex-1 min-w-0 bg-transparent text-sm text-[#F4F1EA] placeholder:text-[#65625C] focus:outline-none font-mono uppercase placeholder:font-sans placeholder:normal-case"
            />
            <button
              type="submit"
              disabled={!joinCode.trim()}
              className="h-9 px-4 rounded-full bg-white/[0.08] hover:bg-white/[0.15] disabled:opacity-35 text-xs font-medium text-[#F4F1EA] transition-colors cursor-pointer disabled:cursor-default"
            >
              Join
            </button>
          </form>
        </div>

        {/* Quiet Secondary Options */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-[#7E7A72]">
          <label className="inline-flex items-center gap-2">
            <span>Name</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Guest"
              maxLength={24}
              className="w-28 bg-transparent border-b border-white/[0.12] focus:border-[#F4F1EA]/50 py-0.5 text-sm text-[#F4F1EA] placeholder:text-[#55524C] focus:outline-none transition-colors"
            />
          </label>

          <span className="text-white/15" aria-hidden="true">
            /
          </span>

          <button
            type="button"
            onClick={() => setShowYoutubeInput((v) => !v)}
            className="hover:text-[#F4F1EA] transition-colors cursor-pointer"
          >
            {showYoutubeInput ? "Hide YouTube link" : "Watch a YouTube link"}
          </button>
        </div>

        {/* Optional Single-Line YouTube Launcher */}
        {showYoutubeInput && (
          <form
            onSubmit={handleYoutubeLaunch}
            className="mt-4 w-full max-w-md h-11 p-1.5 pl-4 rounded-full bg-[#111114] border border-white/[0.1] focus-within:border-white/[0.26] flex items-center gap-2 animate-quiet"
          >
            <label htmlFor="yt-link" className="sr-only">
              YouTube link
            </label>
            <input
              id="yt-link"
              type="url"
              autoFocus
              value={youtubeUrl}
              onChange={(e) => setYoutubeUrl(e.target.value)}
              placeholder="Paste a YouTube URL..."
              className="flex-1 min-w-0 bg-transparent text-sm text-[#F4F1EA] placeholder:text-[#65625C] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!youtubeUrl.trim()}
              className="h-8 px-4 rounded-full bg-[#F4F1EA] hover:bg-white disabled:opacity-35 text-xs font-medium text-[#09090B] transition-colors cursor-pointer"
            >
              Watch
            </button>
          </form>
        )}
      </main>

      {/* Quiet Single-Line Footer */}
      <footer className="w-full max-w-5xl mx-auto py-7 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#65625C]">
        <p>Direct P2P WebRTC · 60fps cinema · No account needed</p>
        <p>Auto Rave detection · OpenSubtitles · On-device Whisper sync</p>
      </footer>
    </div>
  );
}
