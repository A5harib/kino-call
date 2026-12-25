"use client";

import { useEffect, useRef } from "react";
import { MicOff, VideoOff, Crown } from "lucide-react";

interface VideoTileProps {
  stream: MediaStream | null;
  name: string;
  isLocal?: boolean;
  isHost?: boolean;
  micOn: boolean;
  camOn: boolean;
  speaking: boolean;
  rttMs?: number | null;
  voiceVolume?: number; // 0..1.5 for remote peers
  compact?: boolean;
}

export function VideoTile({
  stream,
  name,
  isLocal = false,
  isHost = false,
  micOn,
  camOn,
  speaking,
  rttMs,
  voiceVolume = 1,
  compact = false,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || isLocal) return;
    el.volume = Math.max(0, Math.min(1, voiceVolume));
  }, [voiceVolume, isLocal]);

  const hasVideoTrack =
    camOn && Boolean(stream && stream.getVideoTracks().some((t) => t.enabled && t.readyState === "live"));

  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("") || "K";

  return (
    <div
      className={`relative overflow-hidden rounded-2xl bg-[#101216] border transition-all duration-150 select-none ${
        speaking
          ? "border-amber-400 shadow-[0_0_0_2px_rgba(245,158,11,0.35)]"
          : "border-white/[0.08]"
      } ${compact ? "aspect-video w-full" : "w-full h-full min-h-[180px]"}`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal}
        className={`w-full h-full object-cover transition-opacity duration-200 ${
          isLocal ? "scale-x-[-1]" : ""
        } ${hasVideoTrack ? "opacity-100" : "opacity-0"}`}
      />

      {!hasVideoTrack && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-[#13161C] to-[#0B0D10]">
          <div
            className={`rounded-full flex items-center justify-center font-bold border transition-transform duration-150 ${
              speaking
                ? "border-amber-400/70 bg-amber-500/15 text-amber-300 scale-105"
                : "border-white/[0.12] bg-white/[0.05] text-zinc-200"
            } ${compact ? "w-11 h-11 text-sm" : "w-16 h-16 text-xl"}`}
            style={{ fontFamily: "var(--font-display)" }}
          >
            {initials}
          </div>
          {!compact && (
            <span className="mt-2.5 text-xs text-zinc-500 flex items-center gap-1.5">
              <VideoOff className="w-3.5 h-3.5" />
              Camera off
            </span>
          )}
        </div>
      )}

      {/* Top-right RTT latency pill */}
      {!isLocal && typeof rttMs === "number" && rttMs > 0 && (
        <div className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md bg-black/65 backdrop-blur-sm border border-white/[0.08] text-[10px] font-mono text-emerald-400">
          {rttMs}ms
        </div>
      )}

      {/* Bottom identity bar */}
      <div className="absolute inset-x-0 bottom-0 p-2 sm:p-2.5 bg-gradient-to-t from-black/80 via-black/35 to-transparent flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {isHost && (
            <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          )}
          <span className="text-xs font-medium text-white truncate">
            {name}
            {isLocal ? " (You)" : ""}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!micOn && (
            <span
              title="Microphone muted"
              className="w-5 h-5 rounded-md bg-red-500/85 text-white flex items-center justify-center"
            >
              <MicOff className="w-3 h-3" />
            </span>
          )}
          {speaking && micOn && (
            <span className="flex items-end gap-[2px] h-3 px-1">
              <span className="w-[2px] h-2 bg-amber-400 rounded-full animate-pulse" />
              <span className="w-[2px] h-3 bg-amber-400 rounded-full animate-pulse" />
              <span className="w-[2px] h-1.5 bg-amber-400 rounded-full animate-pulse" />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
