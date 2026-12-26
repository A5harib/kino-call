"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  Captions,
  Check,
  Copy,
  Cpu,
  Download,
  Film,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  MonitorPlay,
  MonitorOff,
  Pause,
  PhoneOff,
  Play,
  RotateCcw,
  RotateCw,
  Send,
  Sparkles,
  Users,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  KinoMeshClient,
  type ChatMessage,
  type RaveRemoteCommand,
  type RaveRoomState,
  type RemotePeerState,
  type TelemetrySnapshot,
} from "@/lib/webrtc";
import {
  TabVideoDetector,
  type VideoDetectionState,
} from "@/lib/videoDetector";
import { CinemaAudioMixer, VoiceActivityMeter } from "@/lib/audioMixer";
import { KinoTabBridge } from "@/lib/tabBridge";
import {
  findActiveCue,
  formatTimecode,
  type SubtitleCue,
} from "@/lib/subtitleParser";
import {
  VoiceSubtitleSyncEngine,
  type VoiceSyncUpdate,
} from "@/lib/voiceSync";
import { VideoTile } from "./VideoTile";
import { YouTubeStage, type YouTubeStageHandle } from "./YouTubeStage";
import { SubtitleDrawer } from "./SubtitleDrawer";
import { WatchTogetherModal } from "./WatchTogetherModal";

const REACTIONS = ["🔥", "😂", "😮", "👏", "❤️", "🍿"];

interface FloatingReaction {
  id: string;
  emoji: string;
  senderName: string;
  leftPct: number;
}

const INITIAL_RAVE_STATE: RaveRoomState = {
  active: false,
  sourceType: "none",
  sourceUrl: "",
  title: "",
  platform: "",
  sharerPeerId: null,
  sharerName: "",
  playing: false,
  currentTime: 0,
  updatedAt: 0,
  playbackRate: 1,
  volume: 0.85,
  hasVideoDetected: false,
};

const INITIAL_VOICE_STATE: VoiceSyncUpdate = {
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

function extractYouTubeId(input: string): string | null {
  try {
    const u = new URL(input);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
    if (host.includes("youtube.com")) {
      if (u.pathname === "/watch") return u.searchParams.get("v");
      if (
        u.pathname.startsWith("/shorts/") ||
        u.pathname.startsWith("/embed/") ||
        u.pathname.startsWith("/live/")
      ) {
        return u.pathname.split("/")[2] || null;
      }
    }
  } catch {
    if (/^[a-zA-Z0-9_-]{11}$/.test(input.trim())) return input.trim();
  }
  return null;
}

/**
 * Always-mounted remote peer audio player so hiding or collapsing the
 * participants rail (on desktop or mobile) never silences friends' voices.
 */
function PeerAudioSink({
  stream,
  volume,
  unlockTrigger,
  onAutoplayBlocked,
}: {
  stream: MediaStream | null;
  volume: number;
  unlockTrigger: number;
  onAutoplayBlocked: () => void;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !stream) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    el.volume = Math.max(0, Math.min(1, volume));
    el.play().catch(() => {
      onAutoplayBlocked();
    });
  }, [stream, volume, unlockTrigger, onAutoplayBlocked]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}

export function KinoRoom({ roomCode }: { roomCode: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const normalizedCode =
    roomCode.toUpperCase().replace(/[^A-Z0-9-]/g, "") || "KINO-0001";

  // Identity & connection state
  const [displayName, setDisplayName] = useState("Guest");
  const [localPeerId, setLocalPeerId] = useState("");
  const [isHost, setIsHost] = useState(false);
  const [connStatus, setConnStatus] = useState<
    "connecting" | "connected" | "reconnecting" | "error"
  >("connecting");
  const [connDetail, setConnDetail] = useState("Starting P2P mesh...");
  const [copiedLink, setCopiedLink] = useState(false);
  const [canShareTab, setCanShareTab] = useState(false);

  // Local media & peers
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [peers, setPeers] = useState<RemotePeerState[]>([]);
  const [audioUnlockTick, setAudioUnlockTick] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>({
    rttMs: 0,
    fps: 60,
    bitrateKbps: 0,
    packetLossPct: 0,
    codec: "VP9 / Opus",
    peerCount: 0,
  });

  // Cinema / Rave Mode state
  const [rave, setRave] = useState<RaveRoomState>(INITIAL_RAVE_STATE);
  const [localCinemaStream, setLocalCinemaStream] = useState<MediaStream | null>(
    null
  );
  const [remoteCinemaStream, setRemoteCinemaStream] =
    useState<MediaStream | null>(null);
  const [detection, setDetection] = useState<VideoDetectionState | null>(null);
  const [ambientColor, setAmbientColor] = useState("rgb(245, 158, 11)");
  const [tabFrozenPaused, setTabFrozenPaused] = useState(false);
  const [directAutoplayBlocked, setDirectAutoplayBlocked] = useState(false);
  const [bridgeConnected, setBridgeConnected] = useState(false);
  const [mediaTime, setMediaTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);

  // Audio Mixer state
  const [movieVolume, setMovieVolume] = useState(0.85);
  const [movieMuted, setMovieMuted] = useState(false);
  const [voiceVolume, setVoiceVolume] = useState(1.0);
  const [autoDuck, setAutoDuck] = useState(true);

  // Subtitles & Tiny Voice Model Sync state
  const [subCues, setSubCues] = useState<SubtitleCue[]>([]);
  const [subTitle, setSubTitle] = useState("");
  const [subLangName, setSubLangName] = useState("");
  const [subEnabled, setSubEnabled] = useState(true);
  const [subOffset, setSubOffset] = useState(0);
  const [subFontSize, setSubFontSize] = useState<"sm" | "md" | "lg">("md");
  const [subClockBase, setSubClockBase] = useState(0);
  const [subClockSetAt, setSubClockSetAt] = useState(0);
  const [voiceSyncEnabled, setVoiceSyncEnabled] = useState(false);
  const [voiceSyncState, setVoiceSyncState] =
    useState<VoiceSyncUpdate>(INITIAL_VOICE_STATE);
  const [activeCueText, setActiveCueText] = useState("");

  // UI Overlays & Panels
  const [showWatchModal, setShowWatchModal] = useState(false);
  const [showSubDrawer, setShowSubDrawer] = useState(false);
  const [showChatDrawer, setShowChatDrawer] = useState(false);
  const [showParticipantsStrip, setShowParticipantsStrip] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  // Chat & Reactions
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [unreadChat, setUnreadChat] = useState(0);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);

  // Imperative refs (prevents stale closures in WebRTC/bridge callbacks!)
  const meshRef = useRef<KinoMeshClient | null>(null);
  const detectorRef = useRef<TabVideoDetector | null>(null);
  const mixerRef = useRef<CinemaAudioMixer | null>(null);
  const bridgeRef = useRef<KinoTabBridge | null>(null);
  const voiceEngineRef = useRef<VoiceSubtitleSyncEngine | null>(null);
  const micMeterRef = useRef<VoiceActivityMeter | null>(null);
  const stageContainerRef = useRef<HTMLDivElement>(null);
  const cinemaVideoRef = useRef<HTMLVideoElement>(null);
  const directVideoRef = useRef<HTMLVideoElement>(null);
  const ytRef = useRef<YouTubeStageHandle>(null);
  const idleTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const raveRef = useRef<RaveRoomState>(INITIAL_RAVE_STATE);
  const localCinemaStreamRef = useRef<MediaStream | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localPeerIdRef = useRef("");
  const subCuesRef = useRef<SubtitleCue[]>([]);
  const subTitleRef = useRef("");
  const subLangNameRef = useRef("");
  const mediaTimeRef = useRef(0);
  const localObjectUrlRef = useRef<string | null>(null);
  const autoDetectedOnceRef = useRef(false);
  const showChatRef = useRef(false);
  const reactionSeqRef = useRef(0);
  const executePlaybackRef = useRef<
    (
      action: RaveRemoteCommand["action"],
      value?: number,
      fromRemote?: boolean,
      actorName?: string
    ) => void
  >(() => {});

  useEffect(() => {
    raveRef.current = rave;
  }, [rave]);

  useEffect(() => {
    localCinemaStreamRef.current = localCinemaStream;
  }, [localCinemaStream]);

  useEffect(() => {
    localStreamRef.current = localStream;
  }, [localStream]);

  useEffect(() => {
    localPeerIdRef.current = localPeerId;
  }, [localPeerId]);

  useEffect(() => {
    subCuesRef.current = subCues;
    subTitleRef.current = subTitle;
    subLangNameRef.current = subLangName;
    voiceEngineRef.current?.setCues(subCues);
  }, [subCues, subTitle, subLangName]);

  useEffect(() => {
    showChatRef.current = showChatDrawer;
  }, [showChatDrawer]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3800);
  }, []);

  const spawnReaction = useCallback(
    (emoji: string, senderName: string, id: string) => {
      const leftPct = 15 + Math.random() * 70;
      setReactions((prev) => [
        ...prev.slice(-14),
        { id, emoji, senderName, leftPct },
      ]);
      window.setTimeout(() => {
        setReactions((prev) => prev.filter((r) => r.id !== id));
      }, 2500);
    },
    []
  );

  const unlockAllAudio = useCallback(() => {
    mixerRef.current?.resume();
    micMeterRef.current?.resume();
    setAudioBlocked(false);
    setAudioUnlockTick((n) => n + 1);
  }, []);

  const handleAutoplayBlocked = useCallback(() => {
    setAudioBlocked(true);
  }, []);

  const activeCinemaStream = localCinemaStream || remoteCinemaStream;
  const isLocalSharer =
    Boolean(localCinemaStream) ||
    (rave.sharerPeerId !== null && rave.sharerPeerId === localPeerId);

  // Stop ONLY our own local cinema capture (does not broadcast stop if another peer is sharing)
  const stopLocalCinemaCaptureOnly = useCallback(() => {
    detectorRef.current?.destroy();
    detectorRef.current = null;
    setDetection(null);
    if (localCinemaStreamRef.current) {
      localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
      localCinemaStreamRef.current = null;
      setLocalCinemaStream(null);
    }
    meshRef.current?.stopCinemaStreamBroadcast();
  }, []);

  // Sync Cinema Audio Mixer when stream / volume / mute / autoDuck changes
  useEffect(() => {
    const mixer = mixerRef.current;
    if (!mixer) return;
    if (remoteCinemaStream) {
      mixer.attachMovieStream(remoteCinemaStream);
    } else if (localCinemaStream && rave.sourceType === "tab") {
      const audioTrack = localCinemaStream.getAudioTracks()[0];
      const settings = audioTrack?.getSettings() as
        | (MediaTrackSettings & { suppressLocalAudioPlayback?: boolean })
        | undefined;
      if (settings?.suppressLocalAudioPlayback) {
        mixer.attachMovieStream(localCinemaStream);
      } else {
        mixer.detachMovieStream();
      }
    } else {
      mixer.detachMovieStream();
    }
  }, [remoteCinemaStream, localCinemaStream, rave.sourceType]);

  useEffect(() => {
    mixerRef.current?.setMovieVolume(movieVolume);
    mixerRef.current?.setMovieMuted(movieMuted || tabFrozenPaused);
    if (directVideoRef.current) {
      directVideoRef.current.volume = Math.max(0, Math.min(1, movieVolume));
      directVideoRef.current.muted = movieMuted;
    }
    if (cinemaVideoRef.current) {
      // Keep cinema video element muted (Web Audio mixer handles remote/suppressed audio without echo)
      cinemaVideoRef.current.muted = true;
    }
  }, [
    movieVolume,
    movieMuted,
    tabFrozenPaused,
    rave.sourceType,
    rave.sourceUrl,
  ]);

  useEffect(() => {
    mixerRef.current?.setAutoDuck(autoDuck);
  }, [autoDuck]);

  const anyoneSpeaking =
    localSpeaking || peers.some((p) => p.profile.speaking);
  useEffect(() => {
    mixerRef.current?.notifyVoiceActivity(anyoneSpeaking);
  }, [anyoneSpeaking]);

  // Attach MediaStream to the Cinema Video stage element
  useEffect(() => {
    const el = cinemaVideoRef.current;
    if (!el) return;
    if (el.srcObject !== activeCinemaStream) {
      el.srcObject = activeCinemaStream;
    }
    if (activeCinemaStream && !tabFrozenPaused) {
      el.play().catch(() => {});
    }
  }, [activeCinemaStream, tabFrozenPaused, rave.active]);

  // Authoritative playback command executor (always invoked via executePlaybackRef)
  const executePlaybackAction = useCallback(
    (
      action: RaveRemoteCommand["action"],
      value?: number,
      fromRemote = false,
      actorName?: string
    ) => {
      const current = raveRef.current;
      if (!current.active) return;

      if (actorName && fromRemote) {
        showToast(`${actorName} triggered ${action}`);
      }

      if (current.sourceType === "youtube") {
        if (action === "play") ytRef.current?.play();
        else if (action === "pause") ytRef.current?.pause();
        else if (action === "toggle") {
          if (current.playing) ytRef.current?.pause();
          else ytRef.current?.play();
        } else if (action === "seek" && typeof value === "number") {
          ytRef.current?.seekTo(value);
        } else if (action === "seekDelta" && typeof value === "number") {
          const cur = ytRef.current?.getCurrentTime() ?? mediaTimeRef.current;
          ytRef.current?.seekTo(Math.max(0, cur + value));
        } else if (action === "volume" && typeof value === "number") {
          setMovieVolume(value);
          setMovieMuted(value === 0);
        }

        if (!fromRemote && action !== "volume") {
          const nextPlaying =
            action === "play"
              ? true
              : action === "pause"
              ? false
              : action === "toggle"
              ? !current.playing
              : current.playing;
          const nextTime =
            action === "seek" && typeof value === "number"
              ? value
              : action === "seekDelta" && typeof value === "number"
              ? Math.max(
                  0,
                  (ytRef.current?.getCurrentTime() ?? mediaTimeRef.current) +
                    value
                )
              : ytRef.current?.getCurrentTime() ?? mediaTimeRef.current;

          const updated: RaveRoomState = {
            ...current,
            playing: nextPlaying,
            currentTime: nextTime,
            updatedAt: Date.now(),
          };
          setRave(updated);
          meshRef.current?.broadcastRaveState(updated);
        }
        return;
      }

      if (current.sourceType === "direct" || current.sourceType === "local") {
        const vid = directVideoRef.current;
        if (action === "volume" && typeof value === "number") {
          setMovieVolume(value);
          setMovieMuted(value === 0);
          return;
        }
        if (vid) {
          let nextPlaying = current.playing;
          if (action === "play") {
            vid.play().then(() => setDirectAutoplayBlocked(false)).catch(() => setDirectAutoplayBlocked(true));
            nextPlaying = true;
          } else if (action === "pause") {
            vid.pause();
            nextPlaying = false;
          } else if (action === "toggle") {
            if (vid.paused) {
              vid.play().then(() => setDirectAutoplayBlocked(false)).catch(() => setDirectAutoplayBlocked(true));
              nextPlaying = true;
            } else {
              vid.pause();
              nextPlaying = false;
            }
          } else if (action === "seek" && typeof value === "number") {
            vid.currentTime = Math.max(0, value);
          } else if (action === "seekDelta" && typeof value === "number") {
            vid.currentTime = Math.max(0, vid.currentTime + value);
          }

          const updated: RaveRoomState = {
            ...current,
            playing: nextPlaying,
            currentTime: vid.currentTime,
            updatedAt: Date.now(),
          };
          setRave(updated);
          // Authoritative sharer always broadcasts updated state (even when triggered by guest command)
          if (!fromRemote || current.sourceType === "local") {
            meshRef.current?.broadcastRaveState(updated);
          }
        }
        return;
      }

      // Shared Browser Tab (Netflix, YouTube tab, Prime Video, Disney+, etc.)
      if (current.sourceType === "tab") {
        const activeLocalTab = localCinemaStreamRef.current;

        if (action === "volume" && typeof value === "number") {
          setMovieVolume(value);
          setMovieMuted(value === 0);
          if (activeLocalTab && bridgeRef.current?.isConnected()) {
            bridgeRef.current.sendCommand("volume", Math.min(1, value));
          }
          return;
        }

        // If we are the tab sharer and the Companion Bridge extension is installed, control real Netflix/YouTube <video>!
        if (activeLocalTab && bridgeRef.current?.isConnected()) {
          bridgeRef.current.sendCommand(action, value).then((res) => {
            if (res.ok && res.state) {
              const now = Date.now();
              const next: RaveRoomState = {
                ...raveRef.current,
                playing: res.state.playing,
                currentTime: res.state.currentTime,
                updatedAt: now,
              };
              setTabFrozenPaused(!res.state.playing);
              setRave(next);
              setSubClockBase(res.state.currentTime);
              setSubClockSetAt(now);
              meshRef.current?.broadcastRaveState(next);
            }
          });
          return;
        }

        // Fallback without extension: synced Cinema Freeze-Frame Pause + Audio Mute across the call
        if (action === "play" || action === "pause" || action === "toggle") {
          const nextPlaying =
            action === "play"
              ? true
              : action === "pause"
              ? false
              : !current.playing;
          setTabFrozenPaused(!nextPlaying);
          if (cinemaVideoRef.current) {
            if (nextPlaying) cinemaVideoRef.current.play().catch(() => {});
            else cinemaVideoRef.current.pause();
          }

          const now = Date.now();
          const currentEst =
            subClockSetAt > 0
              ? subClockBase +
                (current.playing ? (now - subClockSetAt) / 1000 : 0)
              : mediaTimeRef.current;
          setSubClockBase(currentEst);
          setSubClockSetAt(now);

          const updated: RaveRoomState = {
            ...current,
            playing: nextPlaying,
            currentTime: currentEst,
            updatedAt: now,
          };
          setRave(updated);
          meshRef.current?.broadcastRaveState(updated);
        } else if (action === "seekDelta" && typeof value === "number") {
          setSubOffset((prev) => prev + value);
        }
      }
    },
    [showToast, subClockBase, subClockSetAt]
  );

  useEffect(() => {
    executePlaybackRef.current = executePlaybackAction;
  }, [executePlaybackAction]);

  const triggerRaveAction = useCallback(
    (action: RaveRemoteCommand["action"], value?: number) => {
      const current = raveRef.current;
      if (!current.active) return;

      if (action === "volume" && typeof value === "number") {
        setMovieVolume(value);
        setMovieMuted(value === 0);
        if (localCinemaStreamRef.current && bridgeRef.current?.isConnected()) {
          bridgeRef.current.sendCommand("volume", Math.min(1, value));
        }
        return;
      }

      // Convert toggle into explicit play/pause before sending across the network so peers never invert each other
      const explicitAction: RaveRemoteCommand["action"] =
        action === "toggle" ? (current.playing ? "pause" : "play") : action;

      const isGuestOnStreamedSource =
        (current.sourceType === "tab" || current.sourceType === "local") &&
        !localCinemaStreamRef.current &&
        current.sharerPeerId !== localPeerIdRef.current;

      if (isGuestOnStreamedSource) {
        meshRef.current?.sendRaveCommand({
          action: explicitAction,
          value,
          senderName: displayName,
        });
        return;
      }

      executePlaybackAction(explicitAction, value, false);
    },
    [displayName, executePlaybackAction]
  );

  // Periodic sharer position heartbeat (keeps late joiners and cross-device clocks tightly aligned)
  useEffect(() => {
    if (!rave.active || !isLocalSharer) return;
    if (
      rave.sourceType !== "youtube" &&
      rave.sourceType !== "direct" &&
      rave.sourceType !== "local"
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      const cur = raveRef.current;
      if (!cur.active) return;
      const t =
        cur.sourceType === "youtube"
          ? ytRef.current?.getCurrentTime() ?? mediaTimeRef.current
          : directVideoRef.current?.currentTime ?? mediaTimeRef.current;
      if (!Number.isFinite(t)) return;
      meshRef.current?.broadcastRaveState({
        ...cur,
        currentTime: t,
        updatedAt: Date.now(),
      });
    }, 4500);

    return () => clearInterval(timer);
  }, [rave.active, rave.sourceType, isLocalSharer]);

  // Launch Synced YouTube Watch Party
  const handleStartYouTube = useCallback(
    async (rawUrl: string) => {
      const videoId = extractYouTubeId(rawUrl);
      if (!videoId) {
        showToast("Enter a valid YouTube link or video ID");
        return;
      }

      stopLocalCinemaCaptureOnly();

      let title = "YouTube Video";
      try {
        const res = await fetch(
          `/api/media/meta?url=${encodeURIComponent(rawUrl)}`
        );
        const meta = (await res.json()) as { title?: string };
        if (meta.title) title = meta.title;
      } catch {
        // keep default
      }

      const now = Date.now();
      const nextState: RaveRoomState = {
        active: true,
        sourceType: "youtube",
        sourceUrl: videoId,
        title,
        platform: "YouTube",
        sharerPeerId: localPeerIdRef.current || "local",
        sharerName: displayName,
        playing: true,
        currentTime: 0,
        updatedAt: now,
        playbackRate: 1,
        volume: movieVolume,
        hasVideoDetected: true,
      };
      setTabFrozenPaused(false);
      setSubClockBase(0);
      setSubClockSetAt(now);
      setRave(nextState);
      meshRef.current?.broadcastRaveState(nextState);
      showToast(`Rave YouTube active: ${title}`);
    },
    [displayName, movieVolume, showToast, stopLocalCinemaCaptureOnly]
  );

  // Launch Direct Video URL Watch Party
  const handleStartDirectUrl = useCallback(
    (url: string) => {
      stopLocalCinemaCaptureOnly();

      const now = Date.now();
      const title = decodeURIComponent(
        url.split("/").pop()?.split("?")[0] || "Direct Cinema Stream"
      );
      const nextState: RaveRoomState = {
        active: true,
        sourceType: "direct",
        sourceUrl: url,
        title,
        platform: "Direct Stream",
        sharerPeerId: localPeerIdRef.current || "local",
        sharerName: displayName,
        playing: true,
        currentTime: 0,
        updatedAt: now,
        playbackRate: 1,
        volume: movieVolume,
        hasVideoDetected: true,
      };
      setTabFrozenPaused(false);
      setDirectAutoplayBlocked(false);
      setSubClockBase(0);
      setSubClockSetAt(now);
      setRave(nextState);
      meshRef.current?.broadcastRaveState(nextState);
      showToast(`Rave Cinema loaded: ${title}`);
    },
    [displayName, movieVolume, showToast, stopLocalCinemaCaptureOnly]
  );

  // Launch Local Movie File (60fps P2P Stream via captureStream)
  const handleStartLocalFile = useCallback(
    (file: File) => {
      // Check captureStream support upfront (Safari does not support HTMLMediaElement.captureStream)
      const testVid = document.createElement("video") as HTMLVideoElement & {
        captureStream?: () => MediaStream;
        mozCaptureStream?: () => MediaStream;
      };
      if (!testVid.captureStream && !testVid.mozCaptureStream) {
        showToast(
          "Local movie P2P streaming requires Chrome, Brave, Edge, or Firefox."
        );
        return;
      }

      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
      }
      stopLocalCinemaCaptureOnly();

      const objectUrl = URL.createObjectURL(file);
      localObjectUrlRef.current = objectUrl;
      const cleanTitle = file.name.replace(/\.[^.]+$/, "");
      const now = Date.now();

      const nextState: RaveRoomState = {
        active: true,
        sourceType: "local",
        sourceUrl: objectUrl,
        title: cleanTitle,
        platform: "Local 60fps P2P",
        sharerPeerId: localPeerIdRef.current || "local",
        sharerName: displayName,
        playing: true,
        currentTime: 0,
        updatedAt: now,
        playbackRate: 1,
        volume: movieVolume,
        hasVideoDetected: true,
      };
      setTabFrozenPaused(false);
      setDirectAutoplayBlocked(false);
      setSubClockBase(0);
      setSubClockSetAt(now);
      setRave(nextState);
      meshRef.current?.broadcastRaveState(nextState);
      showToast(`Streaming "${cleanTitle}" at 60fps P2P`);
    },
    [displayName, movieVolume, showToast, stopLocalCinemaCaptureOnly]
  );

  // Share Browser Tab with instant video auto-detection -> Rave Mode
  const handleStartTabShare = useCallback(async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast("Tab sharing is supported on desktop browsers only.");
      return;
    }

    try {
      const displayOpts = {
        video: {
          displaySurface: "browser",
          frameRate: { ideal: 60, max: 60 },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: true,
        },
        preferCurrentTab: false,
        selfBrowserSurface: "exclude",
        systemAudio: "exclude",
        surfaceSwitching: "include",
      } as DisplayMediaStreamOptions;

      const stream = await navigator.mediaDevices.getDisplayMedia(displayOpts);
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        try {
          videoTrack.contentHint = "motion";
        } catch {
          // ignore
        }
      }

      if (stream.getAudioTracks().length === 0) {
        showToast(
          "No tab audio captured. Re-share with 'Also share tab audio' checked for sound and voice sync."
        );
      }

      stopLocalCinemaCaptureOnly();

      autoDetectedOnceRef.current = false;
      localCinemaStreamRef.current = stream;
      setLocalCinemaStream(stream);
      setTabFrozenPaused(false);
      const now = Date.now();
      setSubClockBase(0);
      setSubClockSetAt(now);
      meshRef.current?.startCinemaStreamBroadcast(stream);

      const initialLabel = videoTrack?.label || "Shared Tab";
      const baseState: RaveRoomState = {
        active: true,
        sourceType: "tab",
        sourceUrl: "",
        title: initialLabel,
        platform: "Scanning tab...",
        sharerPeerId: localPeerIdRef.current || "local",
        sharerName: displayName,
        playing: true,
        currentTime: 0,
        updatedAt: now,
        playbackRate: 1,
        volume: movieVolume,
        hasVideoDetected: false,
      };
      setRave(baseState);
      meshRef.current?.broadcastRaveState(baseState);

      // Attach lightweight Vision + Audio detector (used strictly for detection + Ambilight, never overrides Pause!)
      detectorRef.current = new TabVideoDetector(stream, (det) => {
        setDetection(det);
        setAmbientColor(det.ambientColor);

        if (det.isVideoDetected && !autoDetectedOnceRef.current) {
          autoDetectedOnceRef.current = true;
          const detectedRave: RaveRoomState = {
            ...raveRef.current,
            active: true,
            sourceType: "tab",
            title: det.inferredTitle,
            platform: det.platform,
            updatedAt: Date.now(),
            hasVideoDetected: true,
          };
          setRave(detectedRave);
          meshRef.current?.broadcastRaveState(detectedRave);
          showToast(
            `Video detected in ${det.platform} tab — Rave Cinema Mode active`
          );

          if (voiceSyncEnabled && stream.getAudioTracks().length > 0) {
            voiceEngineRef.current?.start(stream);
          }
        }
      });

      videoTrack?.addEventListener("ended", () => {
        stopLocalCinemaCaptureOnly();
        setTabFrozenPaused(false);
        const closedState: RaveRoomState = { ...INITIAL_RAVE_STATE };
        setRave(closedState);
        meshRef.current?.broadcastRaveState(closedState);
        voiceEngineRef.current?.stop();
        setVoiceSyncEnabled(false);
      });
    } catch {
      // User cancelled screen picker
    }
  }, [
    displayName,
    movieVolume,
    showToast,
    stopLocalCinemaCaptureOnly,
    voiceSyncEnabled,
  ]);

  const handleStopCinema = useCallback(
    (broadcastToRoom = true) => {
      stopLocalCinemaCaptureOnly();
      setTabFrozenPaused(false);
      const shouldBroadcast =
        broadcastToRoom &&
        raveRef.current.active &&
        (raveRef.current.sharerPeerId === localPeerIdRef.current || isHost);
      const offState = { ...INITIAL_RAVE_STATE };
      setRave(offState);
      if (shouldBroadcast) {
        meshRef.current?.broadcastRaveState(offState);
      }
      voiceEngineRef.current?.stop();
      setVoiceSyncEnabled(false);
    },
    [isHost, stopLocalCinemaCaptureOnly]
  );

  // Boot core engines once on mount
  useEffect(() => {
    const savedName =
      window.localStorage.getItem("kino_display_name")?.trim() ||
      `Viewer-${Math.floor(100 + Math.random() * 900)}`;

    const supportsDisplay =
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getDisplayMedia === "function";

    const mixer = new CinemaAudioMixer();
    mixerRef.current = mixer;

    const bridge = new KinoTabBridge();
    bridgeRef.current = bridge;
    const unsubBridgeConn = bridge.onConnectionChange((connected) => {
      setBridgeConnected(connected);
    });
    const unsubBridgeState = bridge.onTabState((tabState) => {
      if (
        raveRef.current.sourceType === "tab" &&
        raveRef.current.active &&
        localCinemaStreamRef.current
      ) {
        const now = Date.now();
        const jumped = Math.abs(tabState.currentTime - mediaTimeRef.current) > 2;
        setMediaTime(tabState.currentTime);
        mediaTimeRef.current = tabState.currentTime;
        setMediaDuration(tabState.duration);
        setSubClockBase(tabState.currentTime);
        setSubClockSetAt(now);
        if (raveRef.current.playing !== tabState.playing || jumped) {
          const updated: RaveRoomState = {
            ...raveRef.current,
            playing: tabState.playing,
            currentTime: tabState.currentTime,
            updatedAt: now,
          };
          setTabFrozenPaused(!tabState.playing);
          setRave(updated);
          meshRef.current?.broadcastRaveState(updated);
        }
      }
    });

    const voiceEngine = new VoiceSubtitleSyncEngine({
      getHintTime: () => mediaTimeRef.current,
      onUpdate: (update) => {
        setVoiceSyncState(update);
      },
      onTimeLock: (estimatedTime, confidence, heardText) => {
        const now = Date.now();
        setSubClockBase(estimatedTime);
        setSubClockSetAt(now);
        setSubOffset(0);
        setMediaTime(estimatedTime);
        mediaTimeRef.current = estimatedTime;
        if (subCuesRef.current.length > 0) {
          meshRef.current?.broadcastSubtitles({
            title: subTitleRef.current || raveRef.current.title || "Subtitles",
            langName: subLangNameRef.current || "Synced",
            cues: subCuesRef.current,
            clockBaseTime: estimatedTime,
            clockSetAt: now,
            playing: raveRef.current.playing,
            offsetSeconds: 0,
            voiceLocked: true,
            confidence,
            heardText,
          });
        }
      },
    });
    voiceEngineRef.current = voiceEngine;

    const mesh = new KinoMeshClient(normalizedCode, savedName, {
      onReady: (id, hostFlag) => {
        localPeerIdRef.current = id;
        setLocalPeerId(id);
        setIsHost(hostFlag);
      },
      onConnectionStatus: (status, detail) => {
        setConnStatus(status);
        if (detail) setConnDetail(detail);
      },
      onPeersChange: (list) => {
        setPeers(list);
        // If the cinema sharer left the room, exit cinema stage cleanly for viewers
        const curRave = raveRef.current;
        if (
          curRave.active &&
          curRave.sharerPeerId &&
          curRave.sharerPeerId !== localPeerIdRef.current &&
          (curRave.sourceType === "tab" || curRave.sourceType === "local") &&
          !list.some((p) => p.peerId === curRave.sharerPeerId)
        ) {
          setRemoteCinemaStream(null);
          setRave(INITIAL_RAVE_STATE);
        }
      },
      onRemoteCinemaStream: (stream) => {
        setRemoteCinemaStream(stream);
        if (stream && !raveRef.current.active) {
          setRave((prev) => ({
            ...prev,
            active: true,
            sourceType: "tab",
            playing: true,
          }));
        }
      },
      onRaveState: (incoming) => {
        // If another peer started sharing, stop our own local capture so sharers don't clash
        if (
          incoming.active &&
          incoming.sharerPeerId &&
          incoming.sharerPeerId !== localPeerIdRef.current &&
          localCinemaStreamRef.current
        ) {
          stopLocalCinemaCaptureOnly();
        }

        const latencySec = incoming.playing
          ? Math.max(0, (Date.now() - incoming.updatedAt) / 1000)
          : 0;
        const targetTime = Math.max(0, incoming.currentTime + latencySec);

        // Re-anchor subtitle clock on every state transition so viewers never drift after pause/seek
        setSubClockBase(targetTime);
        setSubClockSetAt(Date.now());
        setMediaTime(targetTime);
        mediaTimeRef.current = targetTime;

        setRave(incoming);
        setTabFrozenPaused(incoming.sourceType === "tab" && !incoming.playing);

        if (incoming.active && incoming.sourceType === "youtube" && ytRef.current) {
          const localTime = ytRef.current.getCurrentTime();
          if (Math.abs(localTime - targetTime) > 1.3) {
            ytRef.current.seekTo(targetTime);
          }
          if (incoming.playing) ytRef.current.play();
          else ytRef.current.pause();
        } else if (
          incoming.active &&
          incoming.sourceType === "direct" &&
          directVideoRef.current
        ) {
          if (Math.abs(directVideoRef.current.currentTime - targetTime) > 1.3) {
            directVideoRef.current.currentTime = targetTime;
          }
          if (incoming.playing) {
            directVideoRef.current
              .play()
              .then(() => setDirectAutoplayBlocked(false))
              .catch(() => setDirectAutoplayBlocked(true));
          } else {
            directVideoRef.current.pause();
          }
        }
      },
      onRaveCommand: (cmd) => {
        executePlaybackRef.current(cmd.action, cmd.value, true, cmd.senderName);
      },
      onSubtitlesSync: (payload) => {
        if (!payload) {
          setSubCues([]);
          setSubTitle("");
          setSubLangName("");
          return;
        }
        setSubCues(payload.cues);
        setSubTitle(payload.title);
        setSubLangName(payload.langName);
        setSubClockBase(payload.clockBaseTime);
        setSubClockSetAt(payload.clockSetAt);
        setSubOffset(payload.offsetSeconds);
        setSubEnabled(true);
        if (payload.voiceLocked) {
          showToast(
            `Subtitles voice-locked (${Math.round(payload.confidence * 100)}% match)`
          );
        }
      },
      onChat: (msg) => {
        setMessages((prev) => [...prev.slice(-150), msg]);
        if (!showChatRef.current) {
          setUnreadChat((n) => n + 1);
        }
      },
      onReaction: (emoji, senderName, id) => {
        spawnReaction(emoji, senderName, id);
      },
      onTelemetry: (stats) => {
        setTelemetry(stats);
      },
    });
    meshRef.current = mesh;

    // Resume all Web Audio contexts on first pointer or key interaction
    const onGestureUnlock = () => {
      mixer.resume();
      micMeterRef.current?.resume();
    };
    window.addEventListener("pointerdown", onGestureUnlock, { passive: true });
    window.addEventListener("keydown", onGestureUnlock, { passive: true });

    let mounted = true;
    let activeLocalStream: MediaStream | null = null;

    const initMediaAndConnect = async () => {
      await Promise.resolve();
      if (!mounted) return;
      setDisplayName(savedName);
      setCanShareTab(supportsDisplay);

      let gotAudio = false;
      let gotVideo = false;

      if (navigator.mediaDevices?.getUserMedia) {
        try {
          activeLocalStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: {
              facingMode: "user",
              width: { ideal: 640, max: 1280 },
              height: { ideal: 480, max: 720 },
              frameRate: { ideal: 24, max: 30 },
            },
          });
          gotAudio = activeLocalStream.getAudioTracks().length > 0;
          gotVideo = activeLocalStream.getVideoTracks().length > 0;
        } catch {
          // Try audio-only fallback
          try {
            activeLocalStream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
              video: false,
            });
            gotAudio = activeLocalStream.getAudioTracks().length > 0;
          } catch {
            // Try video-only fallback (e.g., PC with webcam but no mic)
            try {
              activeLocalStream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: {
                  facingMode: "user",
                  width: { ideal: 640, max: 1280 },
                  height: { ideal: 480, max: 720 },
                },
              });
              gotVideo = activeLocalStream.getVideoTracks().length > 0;
            } catch {
              activeLocalStream = null;
            }
          }
        }
      }

      if (!mounted) {
        activeLocalStream?.getTracks().forEach((t) => t.stop());
        return;
      }

      setMicOn(gotAudio);
      setCamOn(gotVideo);

      if (activeLocalStream) {
        localStreamRef.current = activeLocalStream;
        setLocalStream(activeLocalStream);
        if (gotAudio) {
          micMeterRef.current = new VoiceActivityMeter(
            activeLocalStream,
            (speaking) => {
              setLocalSpeaking(speaking);
              mesh.updateLocalProfile({ speaking });
            }
          );
        }
      }

      await mesh.connect(activeLocalStream, {
        micOn: gotAudio,
        camOn: gotVideo,
      });
    };

    initMediaAndConnect();

    return () => {
      mounted = false;
      window.removeEventListener("pointerdown", onGestureUnlock);
      window.removeEventListener("keydown", onGestureUnlock);
      unsubBridgeConn();
      unsubBridgeState();
      bridge.destroy();
      mixer.destroy();
      voiceEngine.destroy();
      detectorRef.current?.destroy();
      detectorRef.current = null;
      micMeterRef.current?.destroy();
      micMeterRef.current = null;
      if (localCinemaStreamRef.current) {
        localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
        localCinemaStreamRef.current = null;
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      mesh.destroy();
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
        localObjectUrlRef.current = null;
      }
      // Reset state cleanly for Next.js 16 Activity cacheComponents preservation
      setPeers([]);
      setRave(INITIAL_RAVE_STATE);
      setLocalStream(null);
      setLocalCinemaStream(null);
      setRemoteCinemaStream(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalizedCode]);

  // Auto-launch YouTube if ?yt= query param was provided from lobby, then strip param from URL
  const ytQueryParam = searchParams.get("yt");
  const ytLaunchedRef = useRef(false);
  useEffect(() => {
    if (ytQueryParam && !ytLaunchedRef.current && localPeerId) {
      ytLaunchedRef.current = true;
      handleStartYouTube(ytQueryParam);
      if (typeof window !== "undefined") {
        window.history.replaceState({}, "", `/room/${normalizedCode}`);
      }
    }
  }, [ytQueryParam, localPeerId, handleStartYouTube, normalizedCode]);

  // Subtitle cue lookup loop (only updates state when cue text actually changes!)
  useEffect(() => {
    if (!subEnabled) return;

    const timer = window.setInterval(() => {
      let currentT = mediaTimeRef.current;

      if (raveRef.current.sourceType === "tab") {
        if (subClockSetAt > 0) {
          const elapsed = raveRef.current.playing
            ? (Date.now() - subClockSetAt) / 1000
            : 0;
          currentT = Math.max(0, subClockBase + elapsed);
          mediaTimeRef.current = currentT;
        }
      } else if (
        (raveRef.current.sourceType === "direct" ||
          raveRef.current.sourceType === "local") &&
        directVideoRef.current
      ) {
        currentT = directVideoRef.current.currentTime;
        mediaTimeRef.current = currentT;
      }

      let nextText = "";
      if (subCues.length > 0) {
        const cue = findActiveCue(subCues, currentT + subOffset);
        nextText = cue ? cue.text : "";
      } else if (voiceSyncEnabled && voiceSyncState.liveCaption) {
        nextText = voiceSyncState.liveCaption;
      }

      setActiveCueText((prev) => (prev === nextText ? prev : nextText));
    }, 120);

    return () => clearInterval(timer);
  }, [
    subCues,
    subEnabled,
    subOffset,
    subClockBase,
    subClockSetAt,
    voiceSyncEnabled,
    voiceSyncState.liveCaption,
  ]);

  // Toggle Mic (supports acquiring mic late if initially unavailable!)
  const toggleMic = useCallback(async () => {
    const existingAudio = localStreamRef.current
      ?.getAudioTracks()
      .find((t) => t.readyState === "live");

    if (existingAudio) {
      const next = !micOn;
      existingAudio.enabled = next;
      setMicOn(next);
      meshRef.current?.updateLocalProfile({ micOn: next });
      return;
    }

    if (!micOn && navigator.mediaDevices?.getUserMedia) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        const newTrack = s.getAudioTracks()[0];
        if (newTrack) {
          const updated = new MediaStream([
            ...(localStreamRef.current?.getVideoTracks() || []),
            newTrack,
          ]);
          localStreamRef.current = updated;
          setLocalStream(updated);
          await meshRef.current?.replaceOutboundTrack("audio", newTrack);
          micMeterRef.current?.destroy();
          micMeterRef.current = new VoiceActivityMeter(updated, (speaking) => {
            setLocalSpeaking(speaking);
            meshRef.current?.updateLocalProfile({ speaking });
          });
          setMicOn(true);
          meshRef.current?.updateLocalProfile({ micOn: true });
        }
      } catch {
        showToast("Microphone permission denied or unavailable.");
      }
    }
  }, [micOn, showToast]);

  // Toggle Camera (supports acquiring camera late if initially unavailable!)
  const toggleCam = useCallback(async () => {
    const existingVideo = localStreamRef.current
      ?.getVideoTracks()
      .find((t) => t.readyState === "live");

    if (existingVideo) {
      const next = !camOn;
      existingVideo.enabled = next;
      setCamOn(next);
      meshRef.current?.updateLocalProfile({ camOn: next });
      return;
    }

    if (!camOn && navigator.mediaDevices?.getUserMedia) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: "user",
            width: { ideal: 640, max: 1280 },
            height: { ideal: 480, max: 720 },
            frameRate: { ideal: 24, max: 30 },
          },
        });
        const newTrack = s.getVideoTracks()[0];
        if (newTrack) {
          const updated = new MediaStream([
            ...(localStreamRef.current?.getAudioTracks() || []),
            newTrack,
          ]);
          localStreamRef.current = updated;
          setLocalStream(updated);
          await meshRef.current?.replaceOutboundTrack("video", newTrack);
          setCamOn(true);
          meshRef.current?.updateLocalProfile({ camOn: true });
        }
      } catch {
        showToast("Camera permission denied or unavailable.");
      }
    }
  }, [camOn, showToast]);

  // Toggle In-Browser Tiny Voice Model Sync
  const handleToggleVoiceSync = useCallback(() => {
    if (voiceSyncEnabled) {
      voiceEngineRef.current?.stop();
      setVoiceSyncEnabled(false);
      return;
    }

    let targetStream: MediaStream | null = activeCinemaStream;
    if (!targetStream && directVideoRef.current) {
      try {
        const vid = directVideoRef.current as HTMLVideoElement & {
          captureStream?: () => MediaStream;
        };
        if (vid.captureStream) {
          targetStream = vid.captureStream();
        }
      } catch {
        targetStream = null;
      }
    }

    if (!targetStream || targetStream.getAudioTracks().length === 0) {
      showToast(
        "No movie audio track found. Share a tab with 'Share tab audio' checked."
      );
      return;
    }

    setVoiceSyncEnabled(true);
    voiceEngineRef.current?.start(targetStream);
    showToast("Starting on-device Whisper-Tiny voice subtitle sync...");
  }, [activeCinemaStream, showToast, voiceSyncEnabled]);

  const handleLoadSubtitles = useCallback(
    (cues: SubtitleCue[], title: string, langName: string) => {
      const now = Date.now();
      const baseTime = mediaTimeRef.current;
      setSubCues(cues);
      setSubTitle(title);
      setSubLangName(langName);
      setSubEnabled(true);
      setSubOffset(0);
      setSubClockBase(baseTime);
      setSubClockSetAt(now);

      meshRef.current?.broadcastSubtitles({
        title,
        langName,
        cues,
        clockBaseTime: baseTime,
        clockSetAt: now,
        playing: raveRef.current.playing,
        offsetSeconds: 0,
        voiceLocked: false,
        confidence: 0,
        heardText: "",
      });

      showToast(`Loaded "${title}" (${cues.length} cues) for everyone`);

      if (
        raveRef.current.sourceType === "tab" &&
        activeCinemaStream &&
        activeCinemaStream.getAudioTracks().length > 0 &&
        !voiceSyncEnabled
      ) {
        setVoiceSyncEnabled(true);
        voiceEngineRef.current?.start(activeCinemaStream);
      }
    },
    [activeCinemaStream, showToast, voiceSyncEnabled]
  );

  const handleClearSubtitles = useCallback(() => {
    setSubCues([]);
    setSubTitle("");
    setSubLangName("");
    setActiveCueText("");
    meshRef.current?.broadcastSubtitles(null);
  }, []);

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    const msg = meshRef.current?.sendChat(text) ?? {
      id: `local-${Date.now()}`,
      senderId: "local",
      senderName: displayName,
      text,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev.slice(-150), msg]);
    setChatInput("");
  };

  const handleSendReaction = (emoji: string) => {
    reactionSeqRef.current += 1;
    const id =
      meshRef.current?.sendReaction(emoji) ?? `rx-${reactionSeqRef.current}`;
    spawnReaction(emoji, displayName, id);
  };

  const handleCopyInvite = async () => {
    const url = `${window.location.origin}/room/${normalizedCode}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      showToast(url);
    }
  };

  const toggleFullscreen = useCallback(() => {
    const target = stageContainerRef.current || document.documentElement;
    if (!document.fullscreenElement) {
      target.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFsChange = () =>
      setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (
      raveRef.current.active &&
      raveRef.current.playing &&
      !showSubDrawer &&
      !showChatDrawer
    ) {
      idleTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 3400);
    }
  }, [showChatDrawer, showSubDrawer]);

  // Keyboard shortcuts (guarded against Ctrl/Cmd/Alt so Ctrl+C / Ctrl+V still work!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if (e.code === "Space" && raveRef.current.active) {
        e.preventDefault();
        triggerRaveAction("toggle");
      } else if (e.key === "m" || e.key === "M") {
        toggleMic();
      } else if (e.key === "v" || e.key === "V") {
        toggleCam();
      } else if (e.key === "c" || e.key === "C") {
        setSubEnabled((s) => !s);
      } else if (e.key === "f" || e.key === "F") {
        toggleFullscreen();
      } else if (e.key === "ArrowUp" && raveRef.current.active) {
        e.preventDefault();
        triggerRaveAction(
          "volume",
          Math.min(2, Number((movieVolume + 0.1).toFixed(2)))
        );
      } else if (e.key === "ArrowDown" && raveRef.current.active) {
        e.preventDefault();
        triggerRaveAction(
          "volume",
          Math.max(0, Number((movieVolume - 0.1).toFixed(2)))
        );
      } else if (e.key === "ArrowRight" && raveRef.current.active) {
        triggerRaveAction("seekDelta", 10);
      } else if (e.key === "ArrowLeft" && raveRef.current.active) {
        triggerRaveAction("seekDelta", -10);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [movieVolume, toggleCam, toggleFullscreen, toggleMic, triggerRaveAction]);

  const handleLocalVideoCanPlay = () => {
    if (
      rave.sourceType !== "local" ||
      !directVideoRef.current ||
      localCinemaStreamRef.current
    ) {
      return;
    }
    const vid = directVideoRef.current as HTMLVideoElement & {
      captureStream?: (fps?: number) => MediaStream;
      mozCaptureStream?: (fps?: number) => MediaStream;
    };
    const captureFn = vid.captureStream || vid.mozCaptureStream;
    if (captureFn) {
      try {
        const stream = captureFn.call(vid, 60);
        localCinemaStreamRef.current = stream;
        setLocalCinemaStream(stream);
        meshRef.current?.startCinemaStreamBroadcast(stream);
      } catch {
        showToast("Could not capture local movie stream in this browser.");
      }
    }
  };

  const totalParticipants = 1 + peers.length;
  const gridColsClass = useMemo(() => {
    if (totalParticipants === 1) return "grid-cols-1 max-w-3xl mx-auto";
    if (totalParticipants === 2)
      return "grid-cols-1 md:grid-cols-2 max-w-5xl mx-auto";
    if (totalParticipants <= 4)
      return "grid-cols-1 sm:grid-cols-2 max-w-5xl mx-auto";
    return "grid-cols-2 lg:grid-cols-3";
  }, [totalParticipants]);

  const subtitleSizeClass =
    subFontSize === "sm"
      ? "text-sm sm:text-base"
      : subFontSize === "lg"
      ? "text-xl sm:text-2xl"
      : "text-base sm:text-xl";

  const canVoiceSync = Boolean(
    (activeCinemaStream && activeCinemaStream.getAudioTracks().length > 0) ||
      rave.sourceType === "local" ||
      rave.sourceType === "direct"
  );

  return (
    <div
      ref={stageContainerRef}
      onMouseMove={bumpControls}
      onClick={unlockAllAudio}
      className="relative h-dvh w-screen overflow-hidden bg-[#08090B] flex flex-col select-none"
    >
      {/* Always-mounted remote voice audio elements (never unmounted when rail hides!) */}
      {peers.map((peer) => (
        <PeerAudioSink
          key={`audio-${peer.peerId}`}
          stream={peer.callStream}
          volume={voiceVolume}
          unlockTrigger={audioUnlockTick}
          onAutoplayBlocked={handleAutoplayBlocked}
        />
      ))}

      {/* Dynamic Ambilight Glow (Rave Cinema Mode) */}
      {rave.active && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 transition-all duration-700 opacity-30"
          style={{
            background: `radial-gradient(circle at 50% 45%, ${ambientColor}, transparent 68%)`,
          }}
        />
      )}

      {/* Top HUD Header */}
      <header
        className={`relative z-30 h-14 px-3 sm:px-4 flex items-center justify-between gap-2 border-b border-white/[0.07] bg-[#08090B]/85 backdrop-blur-md transition-opacity duration-300 shrink-0 ${
          rave.active && !controlsVisible
            ? "opacity-0 pointer-events-none"
            : "opacity-100"
        }`}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-amber-500 text-[#08090B] flex items-center justify-center shrink-0">
            <Film className="w-3.5 h-3.5 stroke-[2.5]" />
          </div>
          <span className="text-sm font-medium tracking-[0.16em] uppercase hidden sm:inline">
            Kino
          </span>

          <button
            type="button"
            onClick={handleCopyInvite}
            className="h-8 px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.09] flex items-center gap-1.5 text-xs font-mono text-zinc-200 cursor-pointer transition-colors"
            title="Copy invite link"
          >
            <span>{normalizedCode}</span>
            {copiedLink ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-zinc-400" />
            )}
          </button>

          {rave.active && (
            <div className="hidden md:flex items-center gap-2 px-2.5 py-1 rounded-lg bg-amber-500/12 border border-amber-500/30 text-xs min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="font-mono text-amber-300 uppercase text-[10px] shrink-0">
                RAVE · {rave.platform || "CINEMA"}
              </span>
              <span className="text-zinc-200 truncate max-w-[200px]">
                {rave.title}
              </span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          {audioBlocked && peers.length > 0 && (
            <button
              type="button"
              onClick={unlockAllAudio}
              className="h-8 px-2.5 rounded-lg bg-amber-500 text-[#09090B] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>Tap for audio</span>
            </button>
          )}

          <div
            className="hidden lg:flex items-center gap-2 px-2.5 h-8 rounded-lg bg-white/[0.03] border border-white/[0.07] text-[11px] font-mono text-zinc-400"
            title={connDetail}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                connStatus === "connected"
                  ? "bg-emerald-400"
                  : connStatus === "error"
                  ? "bg-red-400"
                  : "bg-amber-400 animate-pulse"
              }`}
            />
            <Activity className="w-3 h-3 text-zinc-500" />
            <span className="text-zinc-200">
              {telemetry.rttMs > 0 ? `${telemetry.rttMs}ms` : "Direct P2P"}
            </span>
            <span>·</span>
            <span>{telemetry.fps}fps</span>
            {telemetry.bitrateKbps > 0 && (
              <>
                <span>·</span>
                <span>{(telemetry.bitrateKbps / 1000).toFixed(1)} Mbps</span>
              </>
            )}
          </div>

          {voiceSyncEnabled && (
            <button
              type="button"
              onClick={() => setShowSubDrawer(true)}
              className="hidden sm:flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-emerald-500/12 border border-emerald-500/30 text-[11px] font-mono text-emerald-300 cursor-pointer"
            >
              <Cpu className="w-3.5 h-3.5" />
              <span className="max-w-[140px] truncate">
                {voiceSyncState.status === "locked"
                  ? `Voice Sync ${Math.round(voiceSyncState.confidence * 100)}%`
                  : voiceSyncState.status === "loading"
                  ? `Model ${voiceSyncState.progress}%`
                  : "Listening..."}
              </span>
            </button>
          )}

          {rave.active && (
            <button
              type="button"
              onClick={() => setShowParticipantsStrip((s) => !s)}
              className={`h-8 px-2.5 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer transition-colors ${
                showParticipantsStrip
                  ? "bg-white/[0.1] border-white/[0.18] text-white"
                  : "bg-white/[0.03] border-white/[0.08] text-zinc-400 hover:text-white"
              }`}
              title="Toggle participants rail"
            >
              <Users className="w-3.5 h-3.5" />
              <span className="font-mono">{totalParticipants}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowSubDrawer(true)}
            className={`h-8 px-2.5 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer transition-colors ${
              subCues.length > 0 || voiceSyncEnabled
                ? "bg-amber-500/15 border-amber-500/35 text-amber-300"
                : "bg-white/[0.04] border-white/[0.08] text-zinc-300 hover:bg-white/[0.08]"
            }`}
          >
            <Captions className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Subtitles</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowChatDrawer((s) => {
                const next = !s;
                if (next) setUnreadChat(0);
                return next;
              });
            }}
            className="relative h-8 px-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs text-zinc-300 flex items-center gap-1.5 cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Chat</span>
            {unreadChat > 0 && (
              <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-amber-500 text-[#08090B] text-[10px] font-bold flex items-center justify-center">
                {unreadChat}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="relative flex-1 min-h-0 flex overflow-hidden">
        {rave.active ? (
          <div className="flex-1 min-w-0 flex flex-col md:flex-row relative">
            {/* Cinema Projection Screen */}
            <div className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden">
              {rave.sourceType === "youtube" ? (
                <YouTubeStage
                  ref={ytRef}
                  videoId={rave.sourceUrl}
                  playing={rave.playing}
                  initialTime={subClockBase}
                  volume={movieVolume}
                  muted={movieMuted}
                  onUserPlaybackEvent={(isPlaying, currentTime) => {
                    const next: RaveRoomState = {
                      ...raveRef.current,
                      playing: isPlaying,
                      currentTime,
                      updatedAt: Date.now(),
                    };
                    setRave(next);
                    meshRef.current?.broadcastRaveState(next);
                  }}
                  onTimeTick={(t, d) => {
                    setMediaTime(t);
                    mediaTimeRef.current = t;
                    if (d > 0) setMediaDuration(d);
                  }}
                />
              ) : rave.sourceType === "direct" ||
                (rave.sourceType === "local" && isLocalSharer) ? (
                <video
                  ref={directVideoRef}
                  src={rave.sourceUrl}
                  autoPlay
                  playsInline
                  onCanPlay={handleLocalVideoCanPlay}
                  onPlay={() => setDirectAutoplayBlocked(false)}
                  onTimeUpdate={(e) => {
                    const t = e.currentTarget.currentTime;
                    const d = e.currentTarget.duration;
                    setMediaTime(t);
                    mediaTimeRef.current = t;
                    if (Number.isFinite(d)) setMediaDuration(d);
                  }}
                  className="w-full h-full object-contain bg-black"
                />
              ) : (
                <video
                  ref={cinemaVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-contain bg-black"
                />
              )}

              {rave.sourceType === "tab" &&
                localCinemaStream &&
                !rave.hasVideoDetected && (
                  <div className="absolute top-4 left-4 z-20 px-3 py-1.5 rounded-xl bg-black/75 backdrop-blur-md border border-amber-500/30 flex items-center gap-2 text-xs font-mono text-amber-300">
                    <span className="w-2 h-2 rounded-full bg-amber-400 animate-ping" />
                    Scanning shared tab for playing video...
                  </div>
                )}

              {rave.sourceType === "tab" &&
                rave.hasVideoDetected &&
                controlsVisible && (
                  <div className="absolute top-4 left-4 z-20 flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-1 rounded-lg bg-black/70 backdrop-blur-md border border-white/[0.1] text-[11px] font-mono text-emerald-400 flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      {detection
                        ? `${detection.platform} · ${Math.round(detection.confidence * 100)}% video lock`
                        : "Rave Stream Live"}
                    </span>
                    {!bridgeConnected && localCinemaStream && (
                      <a
                        href="/api/extension"
                        download="kino-tab-bridge-extension.zip"
                        className="px-2.5 py-1 rounded-lg bg-black/70 hover:bg-black/90 backdrop-blur-md border border-amber-500/30 text-[11px] font-mono text-amber-300 flex items-center gap-1.5"
                      >
                        <Download className="w-3 h-3" />
                        Add Tab Bridge for Netflix remote play/pause
                      </a>
                    )}
                  </div>
                )}

              {((tabFrozenPaused && rave.sourceType === "tab") ||
                directAutoplayBlocked) && (
                <div className="absolute inset-0 z-20 bg-black/45 backdrop-blur-[2px] flex flex-col items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (directAutoplayBlocked && directVideoRef.current) {
                        directVideoRef.current
                          .play()
                          .then(() => setDirectAutoplayBlocked(false))
                          .catch(() => {});
                      } else {
                        triggerRaveAction("play");
                      }
                    }}
                    className="w-16 h-16 rounded-full bg-amber-500 hover:bg-amber-400 text-[#08090B] flex items-center justify-center shadow-[0_0_40px_rgba(245,158,11,0.45)] cursor-pointer transition-transform hover:scale-105"
                  >
                    <Play className="w-7 h-7 fill-current ml-0.5" />
                  </button>
                  <p className="text-xs font-mono text-zinc-200 bg-black/70 px-3 py-1 rounded-full border border-white/10">
                    {directAutoplayBlocked
                      ? "Tap to start playback"
                      : "Paused in call · Click or press Space to resume"}
                  </p>
                </div>
              )}

              {subEnabled && activeCueText && (
                <div
                  aria-live="polite"
                  className="pointer-events-none absolute inset-x-4 bottom-16 md:bottom-24 z-20 flex justify-center"
                >
                  <div
                    className={`max-w-3xl px-4 py-2 rounded-xl bg-black/78 backdrop-blur-sm text-white text-center font-medium leading-snug whitespace-pre-line shadow-lg border border-white/[0.06] ${subtitleSizeClass}`}
                  >
                    {activeCueText}
                  </div>
                </div>
              )}

              <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
                {reactions.map((rx) => (
                  <div
                    key={rx.id}
                    className="absolute bottom-20 animate-reaction flex flex-col items-center"
                    style={{ left: `${rx.leftPct}%` }}
                  >
                    <span className="text-3xl drop-shadow-lg">{rx.emoji}</span>
                    <span className="text-[10px] font-mono text-white/80 bg-black/60 px-1.5 py-0.5 rounded mt-0.5">
                      {rx.senderName}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Responsive Participant Strip: horizontal on mobile, side rail on md+ */}
            {showParticipantsStrip && (
              <aside className="flex md:w-64 lg:w-72 shrink-0 border-t md:border-t-0 md:border-l border-white/[0.08] bg-[#0B0D11]/95 flex-row md:flex-col p-2 md:p-3 gap-2 md:gap-2.5 overflow-x-auto md:overflow-y-auto">
                <div className="hidden md:flex items-center justify-between px-1 pb-1">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">
                    In theatre ({totalParticipants})
                  </span>
                  {anyoneSpeaking && autoDuck && (
                    <span className="text-[10px] font-mono text-amber-400">
                      Auto-ducking
                    </span>
                  )}
                </div>

                <div className="w-32 md:w-full shrink-0">
                  <VideoTile
                    stream={localStream}
                    name={displayName}
                    isLocal
                    isHost={isHost}
                    micOn={micOn}
                    camOn={camOn}
                    speaking={localSpeaking}
                    compact
                  />
                </div>

                {peers.map((peer) => (
                  <div key={peer.peerId} className="w-32 md:w-full shrink-0">
                    <VideoTile
                      stream={peer.callStream}
                      name={peer.profile.name}
                      isHost={peer.profile.isHost}
                      micOn={peer.profile.micOn}
                      camOn={peer.profile.camOn}
                      speaking={peer.profile.speaking}
                      rttMs={peer.rttMs}
                      iceStatus={peer.iceStatus}
                      compact
                    />
                  </div>
                ))}
              </aside>
            )}
          </div>
        ) : (
          /* Standard Video Call Grid (my-auto avoids clipping top tile on mobile overflow) */
          <div className="flex-1 p-3 sm:p-6 flex flex-col overflow-y-auto">
            <div className="my-auto w-full flex flex-col items-center">
              <div className={`w-full grid gap-3 sm:gap-4 ${gridColsClass}`}>
                <div className="aspect-video">
                  <VideoTile
                    stream={localStream}
                    name={displayName}
                    isLocal
                    isHost={isHost}
                    micOn={micOn}
                    camOn={camOn}
                    speaking={localSpeaking}
                  />
                </div>

                {peers.map((peer) => (
                  <div key={peer.peerId} className="aspect-video">
                    <VideoTile
                      stream={peer.callStream}
                      name={peer.profile.name}
                      isHost={peer.profile.isHost}
                      micOn={peer.profile.micOn}
                      camOn={peer.profile.camOn}
                      speaking={peer.profile.speaking}
                      rttMs={peer.rttMs}
                      iceStatus={peer.iceStatus}
                    />
                  </div>
                ))}
              </div>

              {peers.length === 0 && (
                <div className="mt-5 flex flex-col sm:flex-row items-center gap-3 px-4 py-3 rounded-2xl bg-[#101216] border border-white/[0.08] text-xs text-zinc-400">
                  <span>
                    Room{" "}
                    <strong className="font-mono text-white">
                      {normalizedCode}
                    </strong>{" "}
                    is ready. Share the link or start watching.
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="h-8 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-white font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      {copiedLink ? "Copied!" : "Copy link"}
                    </button>
                    {canShareTab && (
                      <button
                        type="button"
                        onClick={handleStartTabShare}
                        className="h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#08090B] font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <MonitorPlay className="w-3.5 h-3.5" />
                        Share tab
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 max-w-[90vw] px-4 py-2 rounded-xl bg-[#14171D]/95 border border-amber-500/35 text-xs font-medium text-amber-100 shadow-2xl backdrop-blur-md text-center">
          {toast}
        </div>
      )}

      {/* Bottom Control Deck */}
      <footer
        className={`relative z-30 border-t border-white/[0.08] bg-[#0D1015]/92 backdrop-blur-xl transition-opacity duration-300 shrink-0 pb-[env(safe-area-inset-bottom)] ${
          rave.active && !controlsVisible
            ? "opacity-0 pointer-events-none"
            : "opacity-100"
        }`}
      >
        {rave.active && (
          <div className="px-3 sm:px-4 pt-2 pb-2 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={() => triggerRaveAction("toggle")}
                className="w-9 h-9 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#08090B] flex items-center justify-center cursor-pointer transition-colors"
                title={rave.playing ? "Pause (Space)" : "Play (Space)"}
              >
                {rave.playing ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => triggerRaveAction("seekDelta", -10)}
                className="w-8 h-8 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 flex items-center justify-center cursor-pointer"
                title="Back 10s"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => triggerRaveAction("seekDelta", 10)}
                className="w-8 h-8 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-zinc-200 flex items-center justify-center cursor-pointer"
                title="Forward 10s"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>

              <span className="text-xs font-mono text-zinc-300 px-1 tabular-nums">
                {formatTimecode(mediaTime)}
                {mediaDuration > 0 ? ` / ${formatTimecode(mediaDuration)}` : ""}
              </span>
            </div>

            {mediaDuration > 0 ? (
              <div className="flex-1 min-w-[120px] max-w-md flex items-center">
                <input
                  type="range"
                  aria-label="Seek timeline"
                  min={0}
                  max={mediaDuration}
                  step={0.5}
                  value={Math.min(mediaDuration, mediaTime)}
                  onChange={(e) =>
                    triggerRaveAction("seek", Number(e.target.value))
                  }
                  className="w-full kino-slider"
                />
              </div>
            ) : (
              <div className="hidden xl:flex items-center gap-1">
                {REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => handleSendReaction(emoji)}
                    className="w-8 h-8 rounded-lg hover:bg-white/[0.08] text-base flex items-center justify-center cursor-pointer transition-transform hover:scale-115"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center gap-2 sm:gap-3">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => setMovieMuted((m) => !m)}
                  className="text-zinc-300 hover:text-white cursor-pointer"
                  title="Mute movie audio"
                >
                  {movieMuted || movieVolume === 0 ? (
                    <VolumeX className="w-4 h-4 text-red-400" />
                  ) : movieVolume < 0.6 ? (
                    <Volume1 className="w-4 h-4 text-amber-400" />
                  ) : (
                    <Volume2 className="w-4 h-4 text-amber-400" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Movie volume"
                  min={0}
                  max={rave.sourceType === "tab" ? 2 : 1}
                  step={0.05}
                  value={movieMuted ? 0 : movieVolume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setMovieMuted(v === 0);
                    triggerRaveAction("volume", v);
                  }}
                  className="w-16 sm:w-24 kino-slider"
                />
                <span className="text-[11px] font-mono text-zinc-400 w-9 tabular-nums">
                  {movieMuted ? "0%" : `${Math.round(movieVolume * 100)}%`}
                </span>
              </div>

              <div className="hidden sm:flex items-center gap-1.5 pl-2 border-l border-white/[0.08]">
                <Mic className="w-3.5 h-3.5 text-emerald-400" />
                <input
                  type="range"
                  aria-label="Call voice volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={voiceVolume}
                  onChange={(e) => setVoiceVolume(Number(e.target.value))}
                  className="w-16 kino-slider"
                />
                <button
                  type="button"
                  onClick={() => setAutoDuck((d) => !d)}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                    autoDuck
                      ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
                      : "bg-white/[0.04] border-white/[0.1] text-zinc-500"
                  }`}
                  title="Automatically lower movie volume when friends talk"
                >
                  DUCK
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Primary Call & Watch Dock (fits cleanly on 375px mobile screens) */}
        <div className="px-2 sm:px-4 h-16 flex items-center justify-between gap-1.5">
          <div className="hidden md:flex items-center gap-1">
            {REACTIONS.slice(0, 4).map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => handleSendReaction(emoji)}
                className="w-8 h-8 rounded-lg hover:bg-white/[0.08] text-sm flex items-center justify-center cursor-pointer"
              >
                {emoji}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 mx-auto">
            <button
              type="button"
              onClick={toggleMic}
              className={`h-11 px-3 sm:px-3.5 rounded-xl flex items-center gap-2 text-xs font-medium cursor-pointer transition-colors ${
                micOn
                  ? "bg-white/[0.08] hover:bg-white/[0.14] text-white"
                  : "bg-red-500/90 hover:bg-red-500 text-white"
              }`}
              title="Toggle microphone (M)"
            >
              {micOn ? (
                <Mic className="w-4 h-4" />
              ) : (
                <MicOff className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">{micOn ? "Mic" : "Muted"}</span>
            </button>

            <button
              type="button"
              onClick={toggleCam}
              className={`h-11 px-3 sm:px-3.5 rounded-xl flex items-center gap-2 text-xs font-medium cursor-pointer transition-colors ${
                camOn
                  ? "bg-white/[0.08] hover:bg-white/[0.14] text-white"
                  : "bg-red-500/90 hover:bg-red-500 text-white"
              }`}
              title="Toggle camera (V)"
            >
              {camOn ? (
                <Video className="w-4 h-4" />
              ) : (
                <VideoOff className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">{camOn ? "Cam" : "Off"}</span>
            </button>

            {rave.active ? (
              <button
                type="button"
                onClick={() => handleStopCinema(true)}
                className="h-11 px-3 sm:px-4 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-xs font-semibold flex items-center gap-2 cursor-pointer"
              >
                <MonitorOff className="w-4 h-4" />
                <span className="hidden sm:inline">Stop Cinema</span>
              </button>
            ) : (
              canShareTab && (
                <button
                  type="button"
                  onClick={handleStartTabShare}
                  className="h-11 px-3 sm:px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#08090B] text-xs font-semibold flex items-center gap-2 cursor-pointer shadow-[0_0_24px_rgba(245,158,11,0.25)]"
                  title="Share Netflix, YouTube, or any browser tab (auto-detects video)"
                >
                  <MonitorPlay className="w-4 h-4" />
                  <span className="hidden sm:inline">Share Tab</span>
                </button>
              )
            )}

            <button
              type="button"
              onClick={() => setShowWatchModal(true)}
              className="h-11 px-3 sm:px-3.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-white text-xs font-medium flex items-center gap-2 cursor-pointer"
              title="Watch YouTube, Direct URL, or Local Movie"
            >
              <Film className="w-4 h-4 text-amber-400" />
              <span className="hidden sm:inline">Watch</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (subCues.length === 0 && !voiceSyncEnabled) {
                  setShowSubDrawer(true);
                } else {
                  handleToggleVoiceSync();
                }
              }}
              className={`h-11 px-3 sm:px-3.5 rounded-xl text-xs font-medium flex items-center gap-2 cursor-pointer transition-colors ${
                voiceSyncEnabled
                  ? "bg-emerald-500/20 border border-emerald-500/40 text-emerald-300"
                  : "bg-white/[0.08] hover:bg-white/[0.14] text-zinc-200"
              }`}
              title="Subtitles & AI Voice Auto-Sync"
            >
              <Cpu className="w-4 h-4" />
              <span className="hidden lg:inline">
                {voiceSyncEnabled ? "Voice Sync On" : "Voice Sync"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                // Only stop cinema for the room if WE were the sharer!
                const amSharer =
                  raveRef.current.sharerPeerId === localPeerIdRef.current;
                handleStopCinema(amSharer);
                router.push("/");
              }}
              className="h-11 px-3 sm:px-4 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
              title="Leave call"
            >
              <PhoneOff className="w-4 h-4" />
              <span className="hidden sm:inline">Leave</span>
            </button>
          </div>

          <div className="hidden md:flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={toggleFullscreen}
              className="w-9 h-9 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 flex items-center justify-center cursor-pointer"
              title="Fullscreen (F)"
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </footer>

      <WatchTogetherModal
        open={showWatchModal}
        onClose={() => setShowWatchModal(false)}
        bridgeConnected={bridgeConnected}
        onStartTabShare={handleStartTabShare}
        onStartYouTube={handleStartYouTube}
        onStartDirectUrl={handleStartDirectUrl}
        onStartLocalFile={handleStartLocalFile}
      />

      <SubtitleDrawer
        open={showSubDrawer}
        onClose={() => setShowSubDrawer(false)}
        defaultQuery={
          detection?.inferredTitle ||
          (rave.title && rave.title !== "Shared Tab" ? rave.title : "")
        }
        activeSubTitle={subTitle}
        activeLangName={subLangName}
        cueCount={subCues.length}
        offsetSeconds={subOffset}
        fontSize={subFontSize}
        subtitlesEnabled={subEnabled}
        voiceSyncEnabled={voiceSyncEnabled}
        voiceSyncState={voiceSyncState}
        canVoiceSync={canVoiceSync}
        onToggleSubtitles={() => setSubEnabled((s) => !s)}
        onLoadSubtitles={handleLoadSubtitles}
        onClearSubtitles={handleClearSubtitles}
        onChangeOffset={(delta) =>
          setSubOffset((o) => Number((o + delta).toFixed(2)))
        }
        onChangeFontSize={setSubFontSize}
        onToggleVoiceSync={handleToggleVoiceSync}
        onTriggerVoiceSyncNow={() =>
          voiceEngineRef.current?.triggerImmediateSync()
        }
      />

      {showChatDrawer && (
        <aside
          aria-label="Room chat"
          className="fixed inset-y-0 right-0 z-40 w-full max-w-sm bg-[#101216]/98 backdrop-blur-xl border-l border-white/[0.09] shadow-2xl flex flex-col"
        >
          <div className="px-4 h-14 border-b border-white/[0.08] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-white">Theatre Chat</h2>
            </div>
            <button
              type="button"
              onClick={() => setShowChatDrawer(false)}
              className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center text-zinc-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.length === 0 && (
              <p className="text-xs text-zinc-500 text-center py-10">
                Messages stay direct P2P over WebRTC DataChannels.
              </p>
            )}
            {messages.map((m) => (
              <div key={m.id} className="space-y-0.5">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="font-semibold text-amber-300">
                    {m.senderName}
                  </span>
                  <span className="font-mono text-zinc-600">
                    {new Date(m.timestamp).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
                <p className="text-xs text-zinc-200 leading-relaxed bg-white/[0.04] rounded-xl px-3 py-2 border border-white/[0.06]">
                  {m.text}
                </p>
              </div>
            ))}
          </div>

          <form
            onSubmit={handleSendChat}
            className="p-3 border-t border-white/[0.08] flex gap-2"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Say something..."
              className="flex-1 h-10 px-3 rounded-xl bg-[#08090B] border border-white/[0.1] text-xs text-white placeholder:text-zinc-600 focus:outline-none focus:border-amber-500/70"
            />
            <button
              type="submit"
              aria-label="Send message"
              className="w-10 h-10 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#08090B] flex items-center justify-center cursor-pointer"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </aside>
      )}
    </div>
  );
}
