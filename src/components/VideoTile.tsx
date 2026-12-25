"use client";

import { useEffect, useRef, useState } from "react";
import { MicOff, VideoOff, Crown, Volume2, Loader2, WifiOff } from "lucide-react";
import type { PeerIceStatus } from "@/lib/webrtc";

interface VideoTileProps {
  stream: MediaStream | null;
  name: string;
  isLocal?: boolean;
  isHost?: boolean;
  micOn: boolean;
  camOn: boolean;
  speaking: boolean;
  rttMs?: number | null;
  iceStatus?: PeerIceStatus;
  voiceVolume?: number;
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
  iceStatus = "connected",
  voiceVolume = 1,
  compact = false,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [hasFrames, setHasFrames] = useState(false);
  const [autoplayMuted, setAutoplayMuted] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    let cancelled = false;

    const tryPlay = async () => {
      if (!el.srcObject || cancelled) return;
      try {
        el.muted = isLocal;
        await el.play();
        if (!cancelled) setAutoplayMuted(false);
      } catch {
        // Browser autoplay policy blocked unmuted remote video:
        // fall back to muted playback immediately so video NEVER freezes black!
        if (!isLocal && !cancelled) {
          el.muted = true;
          setAutoplayMuted(true);
          el.play().catch(() => {});
        }
      }
    };

    const syncFrameState = () => {
      if (cancelled) return;
      const liveVideo = Boolean(
        stream &&
          stream
            .getVideoTracks()
            .some((t) => t.enabled && t.readyState === "live" && !t.muted)
      );
      const decoded = el.videoWidth > 0 && el.readyState >= 2;
      setHasFrames(liveVideo && decoded);
    };

    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }

    if (!stream) {
      queueMicrotask(() => {
        if (!cancelled) setHasFrames(false);
      });
      return () => {
        cancelled = true;
      };
    }

    el.addEventListener("loadedmetadata", syncFrameState);
    el.addEventListener("loadeddata", syncFrameState);
    el.addEventListener("playing", syncFrameState);
    el.addEventListener("resize", syncFrameState);
    el.addEventListener("timeupdate", syncFrameState);

    const videoTracks = stream.getVideoTracks();
    const onTrackChange = () => {
      syncFrameState();
      tryPlay();
    };
    videoTracks.forEach((t) => {
      t.addEventListener("unmute", onTrackChange);
      t.addEventListener("mute", syncFrameState);
      t.addEventListener("ended", syncFrameState);
    });

    tryPlay();
    syncFrameState();

    // Unlock audio automatically on the first click anywhere in the window
    const unlockAudio = () => {
      if (!isLocal && el.muted && !cancelled) {
        el.muted = false;
        el.play()
          .then(() => {
            if (!cancelled) setAutoplayMuted(false);
          })
          .catch(() => {});
      }
    };
    window.addEventListener("pointerdown", unlockAudio, { once: true });

    return () => {
      cancelled = true;
      el.removeEventListener("loadedmetadata", syncFrameState);
      el.removeEventListener("loadeddata", syncFrameState);
      el.removeEventListener("playing", syncFrameState);
      el.removeEventListener("resize", syncFrameState);
      el.removeEventListener("timeupdate", syncFrameState);
      videoTracks.forEach((t) => {
        t.removeEventListener("unmute", onTrackChange);
        t.removeEventListener("mute", syncFrameState);
        t.removeEventListener("ended", syncFrameState);
      });
      window.removeEventListener("pointerdown", unlockAudio);
    };
  }, [stream, isLocal]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || isLocal) return;
    el.volume = Math.max(0, Math.min(1, voiceVolume));
  }, [voiceVolume, isLocal]);

  const showVideo = camOn && hasFrames;

  const initials =
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || "")
      .join("") || "K";

  const statusLabel = !camOn
    ? "Camera off"
    : !isLocal && iceStatus === "failed"
    ? "Connection blocked (NAT / firewall)"
    : !isLocal && (!stream || !hasFrames)
    ? iceStatus === "reconnecting"
      ? "Reconnecting..."
      : "Connecting video..."
    : null;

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
        muted={isLocal || autoplayMuted}
        className={`w-full h-full object-cover transition-opacity duration-200 ${
          isLocal ? "scale-x-[-1]" : ""
        } ${showVideo ? "opacity-100" : "opacity-0"}`}
      />

      {!showVideo && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-[#13161C] to-[#0B0D10] px-4 text-center">
          <div
            className={`rounded-full flex items-center justify-center font-medium border transition-transform duration-150 ${
              speaking
                ? "border-amber-400/70 bg-amber-500/15 text-amber-300 scale-105"
                : "border-white/[0.12] bg-white/[0.05] text-zinc-200"
            } ${compact ? "w-11 h-11 text-sm" : "w-16 h-16 text-xl"}`}
          >
            {initials}
          </div>
          {!compact && statusLabel && (
            <span className="mt-2.5 text-xs text-zinc-400 flex items-center gap-1.5">
              {!camOn ? (
                <VideoOff className="w-3.5 h-3.5 text-zinc-500" />
              ) : iceStatus === "failed" ? (
                <WifiOff className="w-3.5 h-3.5 text-red-400" />
              ) : (
                <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin" />
              )}
              {statusLabel}
            </span>
          )}
        </div>
      )}

      {/* Autoplay unmute button if browser blocked unmuted remote audio */}
      {!isLocal && autoplayMuted && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const el = videoRef.current;
            if (!el) return;
            el.muted = false;
            el.play()
              .then(() => setAutoplayMuted(false))
              .catch(() => {});
          }}
          className="absolute top-2.5 left-2.5 z-10 px-2.5 py-1 rounded-lg bg-amber-500 text-[#09090B] text-[11px] font-medium flex items-center gap-1.5 shadow-lg cursor-pointer"
        >
          <Volume2 className="w-3.5 h-3.5" />
          Tap for audio
        </button>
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
