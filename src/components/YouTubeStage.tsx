"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (vol: number) => void;
  mute: () => void;
  unMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (ev: { target: YTPlayerInstance }) => void;
            onStateChange?: (ev: { data: number; target: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState: {
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
        ENDED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface YouTubeStageHandle {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  setVolume: (volume01: number) => void;
  setMuted: (muted: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
}

interface YouTubeStageProps {
  videoId: string;
  playing: boolean;
  volume: number; // 0..1.5
  muted: boolean;
  onUserPlaybackEvent?: (playing: boolean, currentTime: number) => void;
  onTimeTick?: (currentTime: number, duration: number) => void;
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeApi(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(tag);
  });
  return ytApiPromise;
}

export const YouTubeStage = forwardRef<YouTubeStageHandle, YouTubeStageProps>(
  function YouTubeStage(
    { videoId, playing, volume, muted, onUserPlaybackEvent, onTimeTick },
    ref
  ) {
    const mountRef = useRef<HTMLDivElement>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const suppressEmitUntilRef = useRef(0);
    const [ready, setReady] = useState(false);

    useImperativeHandle(ref, () => ({
      play: () => {
        suppressEmitUntilRef.current = Date.now() + 700;
        playerRef.current?.playVideo();
      },
      pause: () => {
        suppressEmitUntilRef.current = Date.now() + 700;
        playerRef.current?.pauseVideo();
      },
      seekTo: (seconds: number) => {
        suppressEmitUntilRef.current = Date.now() + 900;
        playerRef.current?.seekTo(Math.max(0, seconds), true);
      },
      setVolume: (vol01: number) => {
        playerRef.current?.setVolume(Math.round(Math.max(0, Math.min(1, vol01)) * 100));
      },
      setMuted: (m: boolean) => {
        if (m) playerRef.current?.mute();
        else playerRef.current?.unMute();
      },
      getCurrentTime: () => playerRef.current?.getCurrentTime() ?? 0,
      getDuration: () => playerRef.current?.getDuration() ?? 0,
    }));

    useEffect(() => {
      let cancelled = false;
      setReady(false);

      loadYouTubeApi().then(() => {
        if (cancelled || !mountRef.current || !window.YT?.Player) return;
        mountRef.current.innerHTML = "";
        const inner = document.createElement("div");
        inner.className = "w-full h-full";
        mountRef.current.appendChild(inner);

        const player = new window.YT.Player(inner, {
          videoId,
          playerVars: {
            autoplay: 1,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            enablejsapi: 1,
          },
          events: {
            onReady: (ev) => {
              if (cancelled) return;
              playerRef.current = ev.target;
              setReady(true);
              ev.target.setVolume(Math.round(Math.min(1, volume) * 100));
              if (muted) ev.target.mute();
              if (playing) ev.target.playVideo();
            },
            onStateChange: (ev) => {
              if (Date.now() < suppressEmitUntilRef.current) return;
              const t = ev.target.getCurrentTime();
              if (ev.data === window.YT?.PlayerState.PLAYING) {
                onUserPlaybackEvent?.(true, t);
              } else if (ev.data === window.YT?.PlayerState.PAUSED) {
                onUserPlaybackEvent?.(false, t);
              }
            },
          },
        });

        playerRef.current = player;
      });

      return () => {
        cancelled = true;
        try {
          playerRef.current?.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [videoId]);

    useEffect(() => {
      if (!ready || !playerRef.current) return;
      playerRef.current.setVolume(Math.round(Math.max(0, Math.min(1, volume)) * 100));
      if (muted) playerRef.current.mute();
      else playerRef.current.unMute();
    }, [volume, muted, ready]);

    useEffect(() => {
      if (!ready) return;
      const timer = window.setInterval(() => {
        if (!playerRef.current) return;
        const t = playerRef.current.getCurrentTime();
        const d = playerRef.current.getDuration();
        if (Number.isFinite(t)) {
          onTimeTick?.(t, Number.isFinite(d) ? d : 0);
        }
      }, 250);
      return () => clearInterval(timer);
    }, [ready, onTimeTick]);

    return (
      <div className="relative w-full h-full bg-black">
        <div ref={mountRef} className="w-full h-full" />
        {!ready && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#08090B]">
            <div className="flex items-center gap-2.5 text-xs font-mono text-zinc-400">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
              Loading YouTube Rave Player...
            </div>
          </div>
        )}
      </div>
    );
  }
);
