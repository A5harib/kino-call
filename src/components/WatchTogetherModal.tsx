"use client";

import { useRef, useState } from "react";
import {
  Download,
  Film,
  Globe,
  HardDrive,
  MonitorPlay,
  Play,
  Tv,
  X,
} from "lucide-react";

interface WatchTogetherModalProps {
  open: boolean;
  onClose: () => void;
  bridgeConnected: boolean;
  onStartTabShare: () => void;
  onStartYouTube: (url: string) => void;
  onStartDirectUrl: (url: string) => void;
  onStartLocalFile: (file: File) => void;
}

export function WatchTogetherModal({
  open,
  onClose,
  bridgeConnected,
  onStartTabShare,
  onStartYouTube,
  onStartDirectUrl,
  onStartLocalFile,
}: WatchTogetherModalProps) {
  const [ytInput, setYtInput] = useState("");
  const [directInput, setDirectInput] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Start Rave Cinema Watch Party"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
    >
      <div className="w-full max-w-xl rounded-2xl bg-[#101216] border border-white/[0.1] shadow-2xl overflow-hidden">
        <div className="px-5 h-14 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Film className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">
              Watch together in Rave mode
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Option 1: Share Browser Tab (Netflix / Disney+ / Prime / YouTube) */}
          <div className="p-4 rounded-xl bg-amber-500/[0.07] border border-amber-500/25 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <MonitorPlay className="w-4 h-4 text-amber-400" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Share Netflix, YouTube, or any browser tab
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5 leading-relaxed">
                    Kino automatically detects video playback in the tab at
                    60fps, turns on Rave theatre mode, and attaches volume,
                    subtitles, and voice sync. Check &quot;Also share tab audio&quot;.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onStartTabShare();
                }}
                className="h-9 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#08090B] font-semibold text-xs flex items-center gap-2 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Pick streaming tab
              </button>

              {bridgeConnected ? (
                <span className="text-[11px] font-mono text-emerald-400">
                  Tab Remote Bridge connected
                </span>
              ) : (
                <a
                  href="/api/extension"
                  download="kino-tab-bridge-extension.zip"
                  className="text-[11px] font-mono text-zinc-300 hover:text-amber-300 flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  Optional: Tab Play/Pause Bridge (.zip)
                </a>
              )}
            </div>
          </div>

          {/* Option 2: Synced YouTube URL */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!ytInput.trim()) return;
              onStartYouTube(ytInput.trim());
              onClose();
            }}
            className="p-4 rounded-xl bg-[#08090B] border border-white/[0.08] space-y-2.5"
          >
            <div className="flex items-center gap-2">
              <Tv className="w-4 h-4 text-red-400" />
              <h3 className="text-xs font-semibold text-white">
                Synced YouTube player (native play/pause/seek for everyone)
              </h3>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={ytInput}
                onChange={(e) => setYtInput(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=..."
                className="flex-1 h-9 px-3 rounded-lg bg-[#101216] border border-white/[0.1] text-xs text-white placeholder:text-zinc-600 focus:outline-none focus:border-amber-500/70"
              />
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-white/[0.09] hover:bg-white/[0.15] text-xs font-medium text-white cursor-pointer"
              >
                Launch
              </button>
            </div>
          </form>

          {/* Option 3 & 4: Local Movie File + Direct Stream URL */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-4 rounded-xl bg-[#08090B] border border-white/[0.08] space-y-2.5">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-emerald-400" />
                <h3 className="text-xs font-semibold text-white">
                  Local movie file (60fps P2P)
                </h3>
              </div>
              <p className="text-[11px] text-zinc-500">
                Stream .mp4, .mkv, or .webm straight from your computer with
                shared remote controls.
              </p>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="w-full h-9 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-white cursor-pointer"
              >
                Choose movie file
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="video/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    onStartLocalFile(file);
                    onClose();
                  }
                  e.target.value = "";
                }}
                className="hidden"
              />
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!directInput.trim()) return;
                onStartDirectUrl(directInput.trim());
                onClose();
              }}
              className="p-4 rounded-xl bg-[#08090B] border border-white/[0.08] space-y-2.5"
            >
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-zinc-300" />
                <h3 className="text-xs font-semibold text-white">
                  Direct video URL (.mp4 / .webm)
                </h3>
              </div>
              <input
                type="url"
                value={directInput}
                onChange={(e) => setDirectInput(e.target.value)}
                placeholder="https://.../movie.mp4"
                className="w-full h-9 px-3 rounded-lg bg-[#101216] border border-white/[0.1] text-xs text-white placeholder:text-zinc-600 focus:outline-none focus:border-amber-500/70"
              />
              <button
                type="submit"
                className="w-full h-9 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs font-medium text-white cursor-pointer"
              >
                Play URL
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
