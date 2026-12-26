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
  initialTime?: number;
  volume: number;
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
    {
      videoId,
      playing,
      initialTime = 0,
      volume,
      muted,
      onUserPlaybackEvent,
      onTimeTick,
    },
    ref
  ) {
    const mountRef = useRef<HTMLDivElement>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const suppressEmitUntilRef = useRef(0);
    const initialSyncedRef = useRef(false);
    const onUserPlaybackRef = useRef(onUserPlaybackEvent);
    const onTimeTickRef = useRef(onTimeTick);
    const initialTimeRef = useRef(initialTime);
    const playingRef = useRef(playing);

    const [ready, setReady] = useState(false);

    useEffect(() => {
      onUserPlaybackRef.current = onUserPlaybackEvent;
      onTimeTickRef.current = onTimeTick;
      initialTimeRef.current = initialTime;
      playingRef.current = playing;
    });

    useImperativeHandle(ref, () => ({
      play: () => {
        suppressEmitUntilRef.current = Date.now() + 1400;
        playerRef.current?.playVideo();
      },
      pause: () => {
        suppressEmitUntilRef.current = Date.now() + 1400;
        playerRef.current?.pauseVideo();
      },
      seekTo: (seconds: number) => {
        suppressEmitUntilRef.current = Date.now() + 1600;
        playerRef.current?.seekTo(Math.max(0, seconds), true);
      },
      setVolume: (vol01: number) => {
        playerRef.current?.setVolume(
          Math.round(Math.max(0, Math.min(1, vol01)) * 100)
        );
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
      let createdInstance: YTPlayerInstance | null = null;
      initialSyncedRef.current = false;
      playerRef.current = null;
      queueMicrotask(() => {
        if (!cancelled) setReady(false);
      });

      loadYouTubeApi().then(() => {
        if (cancelled || !mountRef.current || !window.YT?.Player) return;
        mountRef.current.innerHTML = "";
        const inner = document.createElement("div");
        inner.className = "w-full h-full";
        mountRef.current.appendChild(inner);

        const startSec = Math.max(0, Math.floor(initialTimeRef.current));

        createdInstance = new window.YT.Player(inner, {
          videoId,
          playerVars: {
            autoplay: playingRef.current ? 1 : 0,
            start: startSec,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            enablejsapi: 1,
          },
          events: {
            onReady: (ev) => {
              if (cancelled) return;
              // Only expose playerRef after onReady guarantees methods exist
              playerRef.current = ev.target;
              setReady(true);
              suppressEmitUntilRef.current = Date.now() + 2000;
              ev.target.setVolume(Math.round(Math.min(1, volume) * 100));
              if (muted) ev.target.mute();
              const targetT = Math.max(0, initialTimeRef.current);
              if (targetT > 1) {
                ev.target.seekTo(targetT, true);
              }
              if (playingRef.current) ev.target.playVideo();
              else ev.target.pauseVideo();
              window.setTimeout(() => {
                initialSyncedRef.current = true;
              }, 2000);
            },
            onStateChange: (ev) => {
              if (!initialSyncedRef.current) return;
              if (Date.now() < suppressEmitUntilRef.current) return;
              const t = ev.target.getCurrentTime();
              if (ev.data === window.YT?.PlayerState.PLAYING) {
                onUserPlaybackRef.current?.(true, t);
              } else if (ev.data === window.YT?.PlayerState.PAUSED) {
                onUserPlaybackRef.current?.(false, t);
              }
            },
          },
        });
      });

      return () => {
        cancelled = true;
        playerRef.current = null;
        try {
          createdInstance?.destroy();
        } catch {
          // ignore
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [videoId]);

    useEffect(() => {
      if (!ready || !playerRef.current) return;
      playerRef.current.setVolume(
        Math.round(Math.max(0, Math.min(1, volume)) * 100)
      );
      if (muted) playerRef.current.mute();
      else playerRef.current.unMute();
    }, [volume, muted, ready]);

    // Stable interval via ref so parent re-renders never reset the 250ms tick
    useEffect(() => {
      if (!ready) return;
      const timer = window.setInterval(() => {
        if (!playerRef.current) return;
        const t = playerRef.current.getCurrentTime();
        const d = playerRef.current.getDuration();
        if (Number.isFinite(t)) {
          onTimeTickRef.current?.(t, Number.isFinite(d) ? d : 0);
        }
      }, 250);
      return () => clearInterval(timer);
    }, [ready]);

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
