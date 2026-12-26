import type Peer from "peerjs";
import type { CallOption, DataConnection, MediaConnection } from "peerjs";
import type { SubtitleCue } from "./subtitleParser";

export type CinemaSourceType = "none" | "tab" | "youtube" | "direct" | "local";

export interface RaveRoomState {
  active: boolean;
  sourceType: CinemaSourceType;
  sourceUrl: string;
  title: string;
  platform: string;
  sharerPeerId: string | null;
  sharerName: string;
  playing: boolean;
  currentTime: number;
  updatedAt: number;
  playbackRate: number;
  volume: number;
  hasVideoDetected: boolean;
}

export interface SyncedSubtitlePayload {
  title: string;
  langName: string;
  cues: SubtitleCue[];
  clockBaseTime: number;
  clockSetAt: number;
  playing: boolean;
  offsetSeconds: number;
  voiceLocked: boolean;
  confidence: number;
  heardText: string;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  system?: boolean;
}

export interface PeerProfile {
  peerId: string;
  clientId: string;
  name: string;
  micOn: boolean;
  camOn: boolean;
  speaking: boolean;
  isHost: boolean;
}

export type PeerIceStatus = "connecting" | "connected" | "reconnecting" | "failed";

export interface RemotePeerState {
  peerId: string;
  profile: PeerProfile;
  callStream: MediaStream | null;
  rttMs: number | null;
  iceStatus: PeerIceStatus;
}

export interface TelemetrySnapshot {
  rttMs: number;
  fps: number;
  bitrateKbps: number;
  packetLossPct: number;
  codec: string;
  peerCount: number;
}

export type RaveRemoteCommand = {
  action: "play" | "pause" | "toggle" | "seek" | "seekDelta" | "volume";
  value?: number;
  senderName: string;
};

type WireMessage =
  | { type: "hello"; profile: PeerProfile }
  | { type: "roster"; peers: string[] }
  | { type: "profile"; profile: PeerProfile }
  | { type: "bye"; peerId: string; clientId: string }
  | { type: "rave-state"; state: RaveRoomState }
  | { type: "rave-cmd"; cmd: RaveRemoteCommand }
  | { type: "subtitles"; payload: SyncedSubtitlePayload | null }
  | { type: "chat"; message: ChatMessage }
  | { type: "reaction"; emoji: string; senderName: string; id: string }
  | { type: "ping"; sentAt: number }
  | { type: "pong"; sentAt: number; responderTime: number };

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.relay.metered.ca:80" },
];

/**
 * sessionStorage survives page reloads in the same tab/mobile browser
 * while staying distinct across multiple tabs in one desktop browser.
 */
function getOrCreateSessionClientId(): string {
  if (typeof window === "undefined") return "srv";
  try {
    let cid = window.sessionStorage.getItem("kino_client_id");
    if (!cid || !/^[a-z0-9]{6,12}$/.test(cid)) {
      cid = Math.random().toString(36).slice(2, 10);
      window.sessionStorage.setItem("kino_client_id", cid);
    }
    return cid;
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
}

/**
 * Creates silent audio + black 2x2 canvas placeholder tracks when a device
 * lacks a mic or camera so every WebRTC offer/answer always includes both
 * audio and video transceivers (allowing instant replaceTrack later and
 * ensuring camera-less viewers still receive everyone else's video).
 */
function createSilentAudioTrack(): MediaStreamTrack | null {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain);
    gain.connect(dest);
    osc.start();
    const track = dest.stream.getAudioTracks()[0];
    if (track) {
      track.enabled = false;
      track.addEventListener("ended", () => {
        try {
          osc.stop();
          ctx.close().catch(() => {});
        } catch {
          // ignore
        }
      });
    }
    return track || null;
  } catch {
    return null;
  }
}

function createBlackVideoTrack(): MediaStreamTrack | null {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 2;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, 2, 2);
    }
    const stream = canvas.captureStream(1);
    const track = stream.getVideoTracks()[0];
    if (track) track.enabled = false;
    return track || null;
  } catch {
    return null;
  }
}

function ensureBidirectionalMediaStream(
  rawStream: MediaStream | null
): {
  stream: MediaStream;
  placeholderTracks: MediaStreamTrack[];
} {
  const tracks: MediaStreamTrack[] = rawStream ? [...rawStream.getTracks()] : [];
  const placeholderTracks: MediaStreamTrack[] = [];

  if (!tracks.some((t) => t.kind === "audio")) {
    const silent = createSilentAudioTrack();
    if (silent) {
      tracks.push(silent);
      placeholderTracks.push(silent);
    }
  }
  if (!tracks.some((t) => t.kind === "video")) {
    const black = createBlackVideoTrack();
    if (black) {
      tracks.push(black);
      placeholderTracks.push(black);
    }
  }

  return { stream: new MediaStream(tracks), placeholderTracks };
}

async function tuneSenderBitrate(
  pc: RTCPeerConnection | undefined,
  isCinema: boolean,
  viewerCount: number
) {
  if (!pc) return;
  try {
    for (const sender of pc.getSenders()) {
      if (!sender.track) continue;
      if (sender.track.kind === "video") {
        try {
          sender.track.contentHint = "motion";
        } catch {
          // ignore
        }
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        if (isCinema) {
          params.degradationPreference = "maintain-framerate";
          params.encodings[0].maxBitrate = Math.max(
            1_500_000,
            Math.floor(7_500_000 / Math.max(1, viewerCount))
          );
          params.encodings[0].maxFramerate = 60;
        } else {
          params.encodings[0].maxBitrate = 650_000;
        }
        await sender.setParameters(params).catch(() => {});
      } else if (sender.track.kind === "audio" && isCinema) {
        try {
          sender.track.contentHint = "music";
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

export interface KinoMeshCallbacks {
  onReady: (peerId: string, isHost: boolean) => void;
  onConnectionStatus: (
    status: "connecting" | "connected" | "reconnecting" | "error",
    detail?: string
  ) => void;
  onPeersChange: (peers: RemotePeerState[]) => void;
  onRemoteCinemaStream: (
    stream: MediaStream | null,
    sharerPeerId: string | null
  ) => void;
  onRaveState: (state: RaveRoomState) => void;
  onRaveCommand: (cmd: RaveRemoteCommand) => void;
  onSubtitlesSync: (payload: SyncedSubtitlePayload | null) => void;
  onChat: (msg: ChatMessage) => void;
  onReaction: (emoji: string, senderName: string, id: string) => void;
  onTelemetry: (stats: TelemetrySnapshot) => void;
}

export class KinoMeshClient {
  private roomCode: string;
  private rendezvousId: string;
  private clientId: string;
  private PeerCtor: typeof Peer | null = null;
  private iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;

  // Primary unique media/data peer (never collides on reload!)
  private peer: Peer | null = null;
  // Lightweight rendezvous peer claiming `kino-<room>-host` to coordinate room roster
  private rendezvousPeer: Peer | null = null;
  private rendezvousConns = new Map<string, DataConnection>();
  private rendezvousClient: DataConnection | null = null;

  private localPeerId = "";
  private isHost = false;
  private localProfile: PeerProfile;
  private callbacks: KinoMeshCallbacks;

  private outboundCallStream: MediaStream | null = null;
  private placeholderTracks: MediaStreamTrack[] = [];
  private localCinemaStream: MediaStream | null = null;

  private dataConns = new Map<string, DataConnection>();
  private callMediaConns = new Map<string, MediaConnection>();
  private incomingCinemaConns = new Map<string, MediaConnection>();
  private outgoingCinemaConns = new Map<string, MediaConnection>();

  private peers = new Map<string, RemotePeerState>();
  private knownPeers = new Set<string>();
  private lastSeenAt = new Map<string, number>();
  private disconnectTimers = new Map<object, number>();
  private clockOffsetsMs = new Map<string, number>();

  private currentRaveState: RaveRoomState | null = null;
  private currentSubtitles: SyncedSubtitlePayload | null = null;

  private broadcastChannel: BroadcastChannel | null = null;
  private statsTimer: number | null = null;
  private pingTimer: number | null = null;
  private redialTimer: number | null = null;
  private rendezvousRetryTimer: number | null = null;
  private lastSweepAt = Date.now();
  private prevBytesSent = 0;
  private prevStatsTime = 0;
  private destroyed = false;

  private boundPageHide: () => void;
  private boundPageShow: (ev: PageTransitionEvent) => void;
  private boundVisibility: () => void;
  private boundOnline: () => void;

  constructor(
    roomCode: string,
    displayName: string,
    callbacks: KinoMeshCallbacks
  ) {
    this.roomCode = roomCode.toUpperCase().replace(/[^A-Z0-9-]/g, "");
    this.rendezvousId = `kino-${this.roomCode.toLowerCase()}-host`;
    this.clientId = getOrCreateSessionClientId();
    this.callbacks = callbacks;
    this.localProfile = {
      peerId: "",
      clientId: this.clientId,
      name: displayName || "Guest",
      micOn: true,
      camOn: true,
      speaking: false,
      isHost: false,
    };

    this.boundPageHide = this.handlePageHide.bind(this);
    this.boundPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted) window.location.reload();
    };
    this.boundVisibility = () => {
      if (document.visibilityState === "visible" && !this.destroyed) {
        this.bumpAllLastSeen();
        this.runRedialPass();
      }
    };
    this.boundOnline = () => {
      if (!this.destroyed) {
        this.bumpAllLastSeen();
        this.ensurePeerConnected();
        this.runRedialPass();
      }
    };
  }

  private handlePageHide() {
    if (this.destroyed) return;
    this.broadcast({
      type: "bye",
      peerId: this.localPeerId,
      clientId: this.clientId,
    });
    try {
      this.rendezvousPeer?.destroy();
      this.peer?.destroy();
    } catch {
      // ignore
    }
  }

  private bumpAllLastSeen() {
    const now = Date.now();
    for (const pid of this.peers.keys()) {
      this.lastSeenAt.set(pid, now);
    }
  }

  /**
   * Strict single-initiator rule prevents WebRTC glare:
   * Only the peer with the lexicographically smaller media peerId dials.
   */
  private shouldInitiateTo(remotePeerId: string): boolean {
    if (!this.localPeerId || remotePeerId === this.localPeerId) return false;
    return this.localPeerId < remotePeerId;
  }

  private clearTimerFor(key: object) {
    const t = this.disconnectTimers.get(key);
    if (t !== undefined) {
      clearTimeout(t);
      this.disconnectTimers.delete(key);
    }
  }

  private evictDuplicateClient(clientId: string, keepPeerId: string) {
    if (!clientId) return;
    for (const [existingPeerId, state] of this.peers.entries()) {
      if (existingPeerId !== keepPeerId && state.profile.clientId === clientId) {
        this.knownPeers.delete(existingPeerId);
        this.removePeer(existingPeerId);
      }
    }
  }

  private removePeer(remoteId: string, forgetFromRoster = false) {
    if (forgetFromRoster) {
      this.knownPeers.delete(remoteId);
    }

    const dc = this.dataConns.get(remoteId);
    if (dc) {
      this.clearTimerFor(dc);
      this.dataConns.delete(remoteId);
      try {
        dc.close();
      } catch {
        // ignore
      }
    }

    const mc = this.callMediaConns.get(remoteId);
    if (mc) {
      this.clearTimerFor(mc);
      this.callMediaConns.delete(remoteId);
      try {
        mc.close();
      } catch {
        // ignore
      }
    }

    const outCin = this.outgoingCinemaConns.get(remoteId);
    if (outCin) {
      this.outgoingCinemaConns.delete(remoteId);
      try {
        outCin.close();
      } catch {
        // ignore
      }
    }

    const inCin = this.incomingCinemaConns.get(remoteId);
    if (inCin) {
      this.incomingCinemaConns.delete(remoteId);
      try {
        inCin.close();
      } catch {
        // ignore
      }
    }

    if (this.currentRaveState?.sharerPeerId === remoteId) {
      this.callbacks.onRemoteCinemaStream(null, null);
    }

    this.lastSeenAt.delete(remoteId);
    this.clockOffsetsMs.delete(remoteId);
    if (this.peers.delete(remoteId)) {
      this.emitPeers();
    }
  }

  private updatePeerIceStatus(remoteId: string, status: PeerIceStatus) {
    const existing = this.peers.get(remoteId);
    if (!existing || existing.iceStatus === status) return;
    existing.iceStatus = status;
    this.emitPeers();
  }

  private watchPeerConnection(
    remoteId: string,
    connObj: DataConnection | MediaConnection,
    pc: RTCPeerConnection | undefined,
    kind: "data" | "media"
  ) {
    if (!pc) return;

    const isCurrentConn = () =>
      kind === "data"
        ? this.dataConns.get(remoteId) === connObj
        : this.callMediaConns.get(remoteId) === connObj;

    const handleState = () => {
      if (this.destroyed || !isCurrentConn()) return;
      const ice = pc.iceConnectionState;
      const conn = pc.connectionState;

      if (ice === "connected" || ice === "completed" || conn === "connected") {
        this.clearTimerFor(connObj);
        this.lastSeenAt.set(remoteId, Date.now());
        this.updatePeerIceStatus(remoteId, "connected");
        if (kind === "media") {
          tuneSenderBitrate(pc, false, Math.max(1, this.peers.size));
        }
        return;
      }

      if (ice === "checking" || ice === "new") {
        this.updatePeerIceStatus(remoteId, "connecting");
        return;
      }

      if (ice === "disconnected" || conn === "disconnected") {
        this.updatePeerIceStatus(remoteId, "reconnecting");
        if (!this.disconnectTimers.has(connObj)) {
          const t = window.setTimeout(() => {
            this.disconnectTimers.delete(connObj);
            if (!isCurrentConn() || this.destroyed) return;
            if (
              pc.iceConnectionState === "disconnected" ||
              pc.iceConnectionState === "failed" ||
              pc.iceConnectionState === "closed"
            ) {
              // Close this dead connection and let the redial loop try to recover
              try {
                connObj.close();
              } catch {
                // ignore
              }
              if (kind === "data") this.dataConns.delete(remoteId);
              else this.callMediaConns.delete(remoteId);
              if (!this.dataConns.has(remoteId) && !this.callMediaConns.has(remoteId)) {
                this.updatePeerIceStatus(remoteId, "reconnecting");
              }
              this.runRedialPass();
            }
          }, 12000);
          this.disconnectTimers.set(connObj, t);
        }
        return;
      }

      if (ice === "failed" || conn === "failed") {
        this.clearTimerFor(connObj);
        // Keep tile visible with "failed" state instead of silently deleting, then refresh ICE & redial
        this.updatePeerIceStatus(remoteId, "failed");
        if (kind === "media" && this.shouldInitiateTo(remoteId)) {
          window.setTimeout(async () => {
            if (this.destroyed || !isCurrentConn()) return;
            this.iceServers = await this.loadIceServers();
            if (this.destroyed || !this.peers.has(remoteId)) return;
            if (
              pc.iceConnectionState === "failed" ||
              pc.connectionState === "failed"
            ) {
              this.dialCallStream(remoteId);
            }
          }, 3000);
        }
      }
    };

    pc.addEventListener("iceconnectionstatechange", handleState);
    pc.addEventListener("connectionstatechange", handleState);
  }

  private async loadIceServers(): Promise<RTCIceServer[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch("/api/ice", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as { iceServers?: RTCIceServer[] };
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          return data.iceServers;
        }
      }
    } catch {
      // Fallback to default STUN list
    } finally {
      clearTimeout(timer);
    }
    return DEFAULT_ICE_SERVERS;
  }

  async connect(
    localStream: MediaStream | null,
    initialMediaFlags?: { micOn: boolean; camOn: boolean }
  ) {
    if (initialMediaFlags) {
      this.localProfile = {
        ...this.localProfile,
        micOn: initialMediaFlags.micOn,
        camOn: initialMediaFlags.camOn,
      };
    }

    const prepared = ensureBidirectionalMediaStream(localStream);
    this.outboundCallStream = prepared.stream;
    this.placeholderTracks = prepared.placeholderTracks;

    this.callbacks.onConnectionStatus("connecting", "Opening direct P2P channel...");

    if (typeof window !== "undefined") {
      // Only pagehide (never beforeunload, which breaks file download links!)
      window.addEventListener("pagehide", this.boundPageHide);
      window.addEventListener("pageshow", this.boundPageShow);
      document.addEventListener("visibilitychange", this.boundVisibility);
      window.addEventListener("online", this.boundOnline);
    }

    const [{ default: PeerCtor }, iceServers] = await Promise.all([
      import("peerjs"),
      this.loadIceServers(),
    ]);
    if (this.destroyed) return;

    this.PeerCtor = PeerCtor;
    this.iceServers = iceServers;

    if (typeof BroadcastChannel !== "undefined") {
      this.broadcastChannel = new BroadcastChannel(`kino-room-${this.roomCode}`);
      this.broadcastChannel.onmessage = (ev) => {
        const data = ev.data as { type?: string; peerId?: string };
        if (data?.type === "announce" && data.peerId && data.peerId !== this.localPeerId) {
          this.knownPeers.add(data.peerId);
          if (this.shouldInitiateTo(data.peerId)) {
            this.connectToPeer(data.peerId);
          }
        }
      };
    }

    // Always allocate a unique media/data peer ID so reloads NEVER hit unavailable-id
    const myMediaId = `kino-${this.roomCode.toLowerCase()}-${this.clientId}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;

    const peer = new PeerCtor(myMediaId, {
      debug: 0,
      config: { iceServers: this.iceServers, iceCandidatePoolSize: 4 },
    });
    this.peer = peer;

    peer.on("open", (id) => {
      if (this.destroyed) return;
      this.localPeerId = id;
      this.localProfile = { ...this.localProfile, peerId: id };
      this.callbacks.onReady(id, this.isHost);
      this.callbacks.onConnectionStatus("connected", "Connected · Direct P2P");

      this.broadcastChannel?.postMessage({ type: "announce", peerId: id });

      // Start rendezvous coordination (claims `kino-<room>-host` or registers with current owner)
      this.claimOrJoinRendezvous();
      this.startLoops();
    });

    peer.on("connection", (conn) => {
      this.setupDataConnection(conn);
    });

    peer.on("call", (call) => {
      const meta = (call.metadata || {}) as {
        kind?: string;
        profile?: PeerProfile;
      };
      const kind = meta.kind || "call";

      if (kind === "cinema") {
        // Incoming cinema stream stored separately from outgoing cinema broadcasts
        const prevIn = this.incomingCinemaConns.get(call.peer);
        if (prevIn && prevIn !== call) {
          try {
            prevIn.close();
          } catch {
            // ignore
          }
        }
        this.incomingCinemaConns.set(call.peer, call);
        call.answer();
        call.on("stream", (remoteStream) => {
          if (this.incomingCinemaConns.get(call.peer) !== call) return;
          const fresh = new MediaStream(remoteStream.getTracks());
          this.callbacks.onRemoteCinemaStream(fresh, call.peer);
        });
        call.on("close", () => {
          if (this.incomingCinemaConns.get(call.peer) !== call) return;
          this.incomingCinemaConns.delete(call.peer);
          this.callbacks.onRemoteCinemaStream(null, null);
        });
        return;
      }

      if (meta.profile?.clientId) {
        this.evictDuplicateClient(meta.profile.clientId, call.peer);
      }

      this.knownPeers.add(call.peer);
      call.answer(this.outboundCallStream ?? undefined);
      this.bindCallConnection(call, meta.profile);
    });

    peer.on("error", (err) => {
      if (this.destroyed) return;
      const errType = (err as { type?: string }).type || "";
      if (errType === "peer-unavailable") {
        // If rendezvous host vanished, race to claim it!
        const msg = err.message || "";
        if (msg.includes(this.rendezvousId)) {
          this.scheduleRendezvousClaim(300 + Math.random() * 700);
        }
        return;
      }
      if (errType === "network" || errType === "disconnected") {
        this.callbacks.onConnectionStatus("reconnecting", "Reconnecting signaling...");
        this.ensurePeerConnected();
        return;
      }
      this.callbacks.onConnectionStatus("error", err.message || "Signaling error");
    });

    peer.on("disconnected", () => {
      if (this.destroyed) return;
      this.callbacks.onConnectionStatus("reconnecting", "Restoring P2P link...");
      setTimeout(() => this.ensurePeerConnected(), 1200);
    });
  }

  private ensurePeerConnected() {
    if (this.destroyed || !this.peer || this.peer.destroyed) return;
    if (this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // ignore
      }
    }
  }

  /**
   * Rendezvous Host Pattern:
   * One lightweight Peer per room holds `kino-<room>-host` solely as a roster directory.
   * When the host reloads or leaves, any surviving peer claims `kino-<room>-host`,
   * so reloaded hosts and late joiners always find the live room and never split.
   */
  private scheduleRendezvousClaim(delayMs: number) {
    if (this.destroyed || this.rendezvousPeer) return;
    if (this.rendezvousRetryTimer !== null) clearTimeout(this.rendezvousRetryTimer);
    this.rendezvousRetryTimer = window.setTimeout(() => {
      this.rendezvousRetryTimer = null;
      this.claimOrJoinRendezvous();
    }, delayMs);
  }

  private claimOrJoinRendezvous() {
    if (this.destroyed || !this.PeerCtor || !this.localPeerId) return;
    if (this.rendezvousPeer && !this.rendezvousPeer.destroyed) return;

    const rPeer = new this.PeerCtor(this.rendezvousId, {
      debug: 0,
      config: { iceServers: this.iceServers },
    });
    this.rendezvousPeer = rPeer;

    rPeer.on("open", () => {
      if (this.destroyed) {
        rPeer.destroy();
        return;
      }
      this.isHost = true;
      this.localProfile = { ...this.localProfile, isHost: true };
      this.callbacks.onReady(this.localPeerId, true);
      this.callbacks.onConnectionStatus("connected", "Room Host · P2P Ready");
      this.broadcast({ type: "profile", profile: this.localProfile });
    });

    rPeer.on("connection", (conn) => {
      const peerMediaId = conn.peer;
      if (peerMediaId === this.localPeerId) {
        conn.close();
        return;
      }

      const onOpen = () => {
        this.rendezvousConns.set(peerMediaId, conn);
        this.knownPeers.add(peerMediaId);

        // Broadcast full roster (including ourselves!) to ALL connected rendezvous clients + mesh peers
        const allMediaIds = Array.from(
          new Set([
            this.localPeerId,
            ...this.rendezvousConns.keys(),
            ...this.dataConns.keys(),
          ])
        );

        const rosterMsg: WireMessage = { type: "roster", peers: allMediaIds };
        for (const rc of this.rendezvousConns.values()) {
          this.sendTo(rc, rosterMsg);
        }
        this.broadcast(rosterMsg);

        // Initiate direct connection if we are the lexicographically smaller peer
        if (this.shouldInitiateTo(peerMediaId)) {
          this.connectToPeer(peerMediaId);
        }
      };

      if (conn.open) onOpen();
      else conn.on("open", onOpen);

      conn.on("close", () => {
        if (this.rendezvousConns.get(peerMediaId) === conn) {
          this.rendezvousConns.delete(peerMediaId);
        }
      });
    });

    rPeer.on("error", (err) => {
      const errType = (err as { type?: string }).type || "";
      if (errType === "unavailable-id") {
        // Another peer already holds the rendezvous ID -> connect to it as a guest!
        try {
          rPeer.destroy();
        } catch {
          // ignore
        }
        if (this.rendezvousPeer === rPeer) {
          this.rendezvousPeer = null;
        }
        this.connectToRendezvousHost();
      }
    });
  }

  private connectToRendezvousHost() {
    if (
      this.destroyed ||
      !this.peer ||
      this.peer.destroyed ||
      this.peer.disconnected ||
      this.rendezvousPeer
    ) {
      return;
    }
    if (this.rendezvousClient && this.rendezvousClient.open) return;

    const conn = this.peer.connect(this.rendezvousId, { reliable: true });
    if (!conn) return;
    this.rendezvousClient = conn;

    conn.on("data", (raw) => {
      const msg = raw as WireMessage;
      if (msg?.type === "roster" && Array.isArray(msg.peers)) {
        this.ingestRoster(msg.peers);
      }
    });

    const onRendezvousDrop = () => {
      if (this.rendezvousClient === conn) {
        this.rendezvousClient = null;
      }
      // Rendezvous host left or reloaded -> race with jitter to claim or reconnect!
      this.scheduleRendezvousClaim(500 + Math.random() * 900);
    };

    conn.on("close", onRendezvousDrop);
    conn.on("error", onRendezvousDrop);
  }

  private ingestRoster(peerIds: string[]) {
    for (const pid of peerIds) {
      if (!pid || pid === this.localPeerId || pid === this.rendezvousId) continue;
      this.knownPeers.add(pid);
      if (!this.dataConns.has(pid) && this.shouldInitiateTo(pid)) {
        this.connectToPeer(pid);
      }
    }
  }

  private connectToPeer(remotePeerId: string) {
    if (
      this.destroyed ||
      !this.peer ||
      this.peer.destroyed ||
      this.peer.disconnected ||
      remotePeerId === this.localPeerId ||
      remotePeerId === this.rendezvousId
    ) {
      return;
    }

    const existingDc = this.dataConns.get(remotePeerId);
    if (!existingDc) {
      const conn = this.peer.connect(remotePeerId, {
        reliable: true,
        metadata: { profile: this.localProfile },
      });
      if (!conn) return;
      this.setupDataConnection(conn);
    }

    if (this.outboundCallStream && !this.callMediaConns.has(remotePeerId)) {
      this.dialCallStream(remotePeerId);
    }
  }

  private dialCallStream(remotePeerId: string) {
    if (
      this.destroyed ||
      !this.peer ||
      this.peer.destroyed ||
      this.peer.disconnected ||
      !this.outboundCallStream
    ) {
      return;
    }

    const prevCall = this.callMediaConns.get(remotePeerId);
    if (prevCall) {
      this.clearTimerFor(prevCall);
      this.callMediaConns.delete(remotePeerId);
      try {
        prevCall.close();
      } catch {
        // ignore
      }
    }

    const opts = {
      constraints: {
        offerToReceiveAudio: true,
        offerToReceiveVideo: true,
      },
      metadata: { kind: "call", profile: this.localProfile },
    } as unknown as CallOption;

    const call = this.peer.call(remotePeerId, this.outboundCallStream, opts);
    if (!call) return;
    this.bindCallConnection(call);
  }

  private dialCinemaStream(remotePeerId: string, stream: MediaStream) {
    if (
      this.destroyed ||
      !this.peer ||
      this.peer.destroyed ||
      this.peer.disconnected ||
      remotePeerId === this.localPeerId
    ) {
      return;
    }

    const existing = this.outgoingCinemaConns.get(remotePeerId);
    if (existing) {
      try {
        existing.close();
      } catch {
        // ignore
      }
      this.outgoingCinemaConns.delete(remotePeerId);
    }

    const call = this.peer.call(remotePeerId, stream, {
      metadata: { kind: "cinema", profile: this.localProfile },
    });
    if (!call) return;
    this.outgoingCinemaConns.set(remotePeerId, call);

    call.peerConnection?.addEventListener("connectionstatechange", () => {
      if (call.peerConnection?.connectionState === "connected") {
        tuneSenderBitrate(
          call.peerConnection,
          true,
          Math.max(1, this.outgoingCinemaConns.size)
        );
      }
    });
    call.on("close", () => {
      if (this.outgoingCinemaConns.get(remotePeerId) === call) {
        this.outgoingCinemaConns.delete(remotePeerId);
      }
    });
  }

  private bindCallConnection(call: MediaConnection, initialProfile?: PeerProfile) {
    const remoteId = call.peer;

    const existingCall = this.callMediaConns.get(remoteId);
    if (existingCall && existingCall !== call) {
      this.clearTimerFor(existingCall);
      try {
        existingCall.close();
      } catch {
        // ignore
      }
    }
    this.callMediaConns.set(remoteId, call);
    this.lastSeenAt.set(remoteId, Date.now());
    this.watchPeerConnection(remoteId, call, call.peerConnection, "media");

    const publishStream = (remoteStream: MediaStream) => {
      if (this.destroyed || this.callMediaConns.get(remoteId) !== call) return;
      const existing = this.peers.get(remoteId);
      const profile: PeerProfile = existing?.profile ??
        initialProfile ?? {
          peerId: remoteId,
          clientId: "",
          name: "Connecting...",
          micOn: true,
          camOn: true,
          speaking: false,
          isHost: false,
        };

      if (profile.clientId) {
        this.evictDuplicateClient(profile.clientId, remoteId);
      }

      const cloned = new MediaStream(remoteStream.getTracks());
      this.peers.set(remoteId, {
        peerId: remoteId,
        profile: { ...profile, peerId: remoteId },
        callStream: cloned,
        rttMs: existing?.rttMs ?? null,
        iceStatus: existing?.iceStatus ?? "connecting",
      });
      this.emitPeers();
    };

    call.on("stream", (remoteStream) => {
      publishStream(remoteStream);
      remoteStream.onaddtrack = () => publishStream(remoteStream);
      remoteStream.onremovetrack = () => publishStream(remoteStream);
    });

    call.on("close", () => {
      this.clearTimerFor(call);
      if (this.callMediaConns.get(remoteId) !== call) return;
      this.callMediaConns.delete(remoteId);
      const dc = this.dataConns.get(remoteId);
      if (!dc || !dc.open) {
        this.removePeer(remoteId);
      }
    });

    call.on("error", () => {
      if (this.callMediaConns.get(remoteId) !== call) return;
      this.updatePeerIceStatus(remoteId, "failed");
    });
  }

  private setupDataConnection(conn: DataConnection) {
    const remoteId = conn.peer;
    if (remoteId === this.localPeerId || remoteId === this.rendezvousId) return;

    const metaProfile = (conn.metadata as { profile?: PeerProfile } | undefined)?.profile;
    if (metaProfile?.clientId) {
      this.evictDuplicateClient(metaProfile.clientId, remoteId);
    }

    const prevDc = this.dataConns.get(remoteId);
    if (prevDc && prevDc !== conn) {
      this.clearTimerFor(prevDc);
      try {
        prevDc.close();
      } catch {
        // ignore
      }
    }
    this.dataConns.set(remoteId, conn);
    this.knownPeers.add(remoteId);
    this.watchPeerConnection(remoteId, conn, conn.peerConnection, "data");

    const handleOpen = () => {
      if (this.destroyed || this.dataConns.get(remoteId) !== conn) return;
      this.lastSeenAt.set(remoteId, Date.now());

      if (!this.peers.has(remoteId)) {
        this.peers.set(remoteId, {
          peerId: remoteId,
          profile: metaProfile
            ? { ...metaProfile, peerId: remoteId }
            : {
                peerId: remoteId,
                clientId: "",
                name: "Joining...",
                micOn: true,
                camOn: true,
                speaking: false,
                isHost: false,
              },
          callStream: null,
          rttMs: null,
          iceStatus: "connecting",
        });
        this.emitPeers();
      }

      this.sendTo(conn, { type: "hello", profile: this.localProfile });

      // Broadcast updated roster to ALL peers so 3+ participant meshes always connect regardless of join order
      const allPeers = Array.from(
        new Set([this.localPeerId, ...this.dataConns.keys()])
      );
      this.broadcast({ type: "roster", peers: allPeers });

      if (this.currentRaveState && this.currentRaveState.active) {
        this.sendTo(conn, { type: "rave-state", state: this.currentRaveState });
      }
      if (this.currentSubtitles) {
        this.sendTo(conn, { type: "subtitles", payload: this.currentSubtitles });
      }
      if (this.localCinemaStream) {
        this.dialCinemaStream(remoteId, this.localCinemaStream);
      }
    };

    if (conn.open) {
      handleOpen();
    } else {
      conn.on("open", handleOpen);
    }

    conn.on("data", (raw) => {
      if (this.dataConns.get(remoteId) !== conn) return;
      const msg = raw as WireMessage;
      if (!msg || typeof msg !== "object" || !("type" in msg)) return;
      this.lastSeenAt.set(remoteId, Date.now());

      switch (msg.type) {
        case "hello":
        case "profile": {
          if (msg.profile.clientId) {
            this.evictDuplicateClient(msg.profile.clientId, remoteId);
          }
          const prev = this.peers.get(remoteId);
          this.peers.set(remoteId, {
            peerId: remoteId,
            profile: { ...msg.profile, peerId: remoteId },
            callStream: prev?.callStream ?? null,
            rttMs: prev?.rttMs ?? null,
            iceStatus: prev?.iceStatus ?? "connected",
          });
          this.emitPeers();
          break;
        }
        case "bye": {
          this.removePeer(remoteId, true);
          if (msg.clientId) {
            this.evictDuplicateClient(msg.clientId, "");
          }
          break;
        }
        case "roster": {
          this.ingestRoster(msg.peers);
          break;
        }
        case "rave-state": {
          // Adjust remote updatedAt using measured peer clock offset for tight cross-device sync
          const offsetMs = this.clockOffsetsMs.get(remoteId) ?? 0;
          const adjusted: RaveRoomState = {
            ...msg.state,
            updatedAt: msg.state.updatedAt - offsetMs,
          };
          this.currentRaveState = adjusted;
          this.callbacks.onRaveState(adjusted);
          break;
        }
        case "rave-cmd": {
          this.callbacks.onRaveCommand(msg.cmd);
          break;
        }
        case "subtitles": {
          const offsetMs = this.clockOffsetsMs.get(remoteId) ?? 0;
          const adjusted = msg.payload
            ? {
                ...msg.payload,
                clockSetAt: msg.payload.clockSetAt - offsetMs,
              }
            : null;
          this.currentSubtitles = adjusted;
          this.callbacks.onSubtitlesSync(adjusted);
          break;
        }
        case "chat": {
          this.callbacks.onChat(msg.message);
          break;
        }
        case "reaction": {
          this.callbacks.onReaction(msg.emoji, msg.senderName, msg.id);
          break;
        }
        case "ping": {
          this.sendTo(conn, {
            type: "pong",
            sentAt: msg.sentAt,
            responderTime: Date.now(),
          });
          break;
        }
        case "pong": {
          const now = Date.now();
          const rtt = Math.max(1, Math.round(now - msg.sentAt));
          // NTP-style clock offset: remoteClock - localClock
          const offset = Math.round(msg.responderTime - (msg.sentAt + rtt / 2));
          const prevOffset = this.clockOffsetsMs.get(remoteId);
          this.clockOffsetsMs.set(
            remoteId,
            prevOffset === undefined ? offset : Math.round(prevOffset * 0.7 + offset * 0.3)
          );
          const prev = this.peers.get(remoteId);
          if (prev) {
            prev.rttMs = rtt;
            this.emitPeers();
          }
          break;
        }
      }
    });

    const handleLeave = () => {
      this.clearTimerFor(conn);
      // Connection-scoped check so a late close on an old connection never kills a newer replacement!
      if (this.dataConns.get(remoteId) !== conn) return;
      this.dataConns.delete(remoteId);
      const mc = this.callMediaConns.get(remoteId);
      const mediaAlive =
        mc?.peerConnection?.iceConnectionState === "connected" ||
        mc?.peerConnection?.iceConnectionState === "completed";
      if (!mediaAlive) {
        this.updatePeerIceStatus(remoteId, "reconnecting");
        this.runRedialPass();
      }
    };

    conn.on("close", handleLeave);
    conn.on("error", handleLeave);
  }

  private runRedialPass() {
    if (this.destroyed || !this.peer || this.peer.destroyed) return;
    if (this.peer.disconnected) {
      this.ensurePeerConnected();
      return;
    }

    // Ensure rendezvous connection or ownership stays alive
    if (!this.rendezvousPeer && (!this.rendezvousClient || !this.rendezvousClient.open)) {
      this.claimOrJoinRendezvous();
    }

    for (const pid of this.knownPeers) {
      if (pid === this.localPeerId || pid === this.rendezvousId) continue;
      const dc = this.dataConns.get(pid);
      if ((!dc || !dc.open) && this.shouldInitiateTo(pid)) {
        if (dc && !dc.open) {
          // Allow fresh retry if old pending data connection died
          const last = this.lastSeenAt.get(pid) ?? 0;
          if (Date.now() - last > 5000) {
            this.dataConns.delete(pid);
            try {
              dc.close();
            } catch {
              // ignore
            }
          }
        }
        this.connectToPeer(pid);
      }
    }
  }

  private sendTo(conn: DataConnection, msg: WireMessage) {
    if (conn.open) {
      try {
        conn.send(msg);
      } catch {
        // ignore transient send failure
      }
    }
  }

  private broadcast(msg: WireMessage) {
    for (const conn of this.dataConns.values()) {
      this.sendTo(conn, msg);
    }
  }

  private emitPeers() {
    this.callbacks.onPeersChange(Array.from(this.peers.values()));
  }

  updateLocalProfile(patch: Partial<PeerProfile>) {
    this.localProfile = { ...this.localProfile, ...patch };
    this.broadcast({ type: "profile", profile: this.localProfile });
  }

  /**
   * Swaps a newly acquired real camera or mic track into every live PeerConnection
   * without renegotiation (supports turning cam/mic on after joining without one).
   */
  async replaceOutboundTrack(kind: "audio" | "video", newTrack: MediaStreamTrack) {
    if (this.outboundCallStream) {
      for (const old of this.outboundCallStream.getTracks()) {
        if (old.kind === kind) {
          this.outboundCallStream.removeTrack(old);
          if (this.placeholderTracks.includes(old)) {
            old.stop();
          }
        }
      }
      this.outboundCallStream.addTrack(newTrack);
    }

    for (const call of this.callMediaConns.values()) {
      const pc = call.peerConnection;
      if (!pc) continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === kind) {
          await sender.replaceTrack(newTrack).catch(() => {});
        }
      }
    }
  }

  startCinemaStreamBroadcast(stream: MediaStream) {
    this.localCinemaStream = stream;
    for (const peerId of this.dataConns.keys()) {
      this.dialCinemaStream(peerId, stream);
    }
  }

  stopCinemaStreamBroadcast() {
    this.localCinemaStream = null;
    for (const call of this.outgoingCinemaConns.values()) {
      try {
        call.close();
      } catch {
        // ignore
      }
    }
    this.outgoingCinemaConns.clear();
  }

  broadcastRaveState(state: RaveRoomState) {
    this.currentRaveState = state;
    this.broadcast({ type: "rave-state", state });
  }

  sendRaveCommand(cmd: RaveRemoteCommand) {
    this.broadcast({ type: "rave-cmd", cmd });
  }

  broadcastSubtitles(payload: SyncedSubtitlePayload | null) {
    this.currentSubtitles = payload;
    this.broadcast({ type: "subtitles", payload });
  }

  sendChat(text: string): ChatMessage {
    const message: ChatMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      senderId: this.localPeerId || "local",
      senderName: this.localProfile.name,
      text,
      timestamp: Date.now(),
    };
    this.broadcast({ type: "chat", message });
    return message;
  }

  sendReaction(emoji: string): string {
    const id = `rx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.broadcast({
      type: "reaction",
      emoji,
      senderName: this.localProfile.name,
      id,
    });
    return id;
  }

  private startLoops() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.redialTimer) clearInterval(this.redialTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);

    this.lastSweepAt = Date.now();

    // Heartbeat + sleep-aware dead-peer sweeper (28s grace so mobile app switches recover!)
    this.pingTimer = window.setInterval(() => {
      const now = Date.now();
      const gap = now - this.lastSweepAt;
      this.lastSweepAt = now;

      // If JS was frozen/backgrounded (e.g. mobile app switch), reset timers & redial instead of evicting
      if (gap > 6500) {
        this.bumpAllLastSeen();
        this.runRedialPass();
        return;
      }

      this.broadcast({ type: "ping", sentAt: now });

      for (const peerId of Array.from(this.peers.keys())) {
        const last = this.lastSeenAt.get(peerId) ?? 0;
        const callPc = this.callMediaConns.get(peerId)?.peerConnection;
        const iceConnected =
          callPc?.iceConnectionState === "connected" ||
          callPc?.iceConnectionState === "completed";
        const dcOpen = Boolean(this.dataConns.get(peerId)?.open);

        if (!iceConnected && !dcOpen && now - last > 28000) {
          this.removePeer(peerId, true);
        } else if (dcOpen && now - last > 26000) {
          this.removePeer(peerId, false);
          this.runRedialPass();
        }
      }
    }, 2500);

    // Periodic recovery redial every 3s for dropped peers or host reload
    this.redialTimer = window.setInterval(() => {
      this.runRedialPass();
    }, 3000);

    this.statsTimer = window.setInterval(async () => {
      const sampleConn =
        Array.from(this.outgoingCinemaConns.values())[0] ||
        Array.from(this.incomingCinemaConns.values())[0] ||
        Array.from(this.callMediaConns.values())[0];

      const peerRtts = Array.from(this.peers.values())
        .map((p) => p.rttMs)
        .filter((v): v is number => v !== null);
      const avgDataRtt =
        peerRtts.length > 0
          ? Math.round(peerRtts.reduce((a, b) => a + b, 0) / peerRtts.length)
          : 0;

      if (!sampleConn?.peerConnection) {
        this.callbacks.onTelemetry({
          rttMs: avgDataRtt,
          fps: this.localCinemaStream ? 60 : this.outboundCallStream ? 24 : 0,
          bitrateKbps: 0,
          packetLossPct: 0,
          codec: "VP9 / Opus",
          peerCount: this.peers.size,
        });
        return;
      }

      try {
        const stats = await sampleConn.peerConnection.getStats();
        let rttMs = avgDataRtt;
        let fps = 0;
        let bytesSent = 0;
        let packetsLost = 0;
        let packetsTotal = 0;
        let codec = "VP9";

        stats.forEach((report) => {
          if (
            report.type === "candidate-pair" &&
            report.state === "succeeded" &&
            typeof report.currentRoundTripTime === "number"
          ) {
            rttMs = Math.max(1, Math.round(report.currentRoundTripTime * 1000));
          }
          if (report.type === "outbound-rtp" && report.kind === "video") {
            if (typeof report.framesPerSecond === "number") {
              fps = Math.round(report.framesPerSecond);
            }
            if (typeof report.bytesSent === "number") {
              bytesSent += report.bytesSent;
            }
          }
          if (report.type === "inbound-rtp" && report.kind === "video") {
            if (typeof report.framesPerSecond === "number" && fps === 0) {
              fps = Math.round(report.framesPerSecond);
            }
            if (typeof report.packetsLost === "number") {
              packetsLost += report.packetsLost;
            }
            if (typeof report.packetsReceived === "number") {
              packetsTotal += report.packetsReceived;
            }
          }
          if (
            report.type === "codec" &&
            typeof report.mimeType === "string" &&
            report.mimeType.startsWith("video/")
          ) {
            codec = report.mimeType.replace("video/", "").toUpperCase();
          }
        });

        const now = performance.now();
        let bitrateKbps = 0;
        if (this.prevStatsTime > 0 && bytesSent >= this.prevBytesSent) {
          const dt = (now - this.prevStatsTime) / 1000;
          if (dt > 0) {
            bitrateKbps = Math.round(
              ((bytesSent - this.prevBytesSent) * 8) / (dt * 1000)
            );
          }
        }
        this.prevBytesSent = bytesSent;
        this.prevStatsTime = now;

        const packetLossPct =
          packetsTotal + packetsLost > 0
            ? Number(((packetsLost / (packetsTotal + packetsLost)) * 100).toFixed(1))
            : 0;

        this.callbacks.onTelemetry({
          rttMs,
          fps: fps || (this.localCinemaStream ? 60 : 24),
          bitrateKbps,
          packetLossPct,
          codec,
          peerCount: this.peers.size,
        });
      } catch {
        // ignore stats error
      }
    }, 1600);
  }

  getPeerId(): string {
    return this.localPeerId;
  }

  destroy() {
    if (this.destroyed) return;
    this.broadcast({
      type: "bye",
      peerId: this.localPeerId,
      clientId: this.clientId,
    });
    this.destroyed = true;

    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.boundPageHide);
      window.removeEventListener("pageshow", this.boundPageShow);
      document.removeEventListener("visibilitychange", this.boundVisibility);
      window.removeEventListener("online", this.boundOnline);
    }
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.redialTimer) clearInterval(this.redialTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    if (this.rendezvousRetryTimer) clearTimeout(this.rendezvousRetryTimer);
    for (const t of this.disconnectTimers.values()) clearTimeout(t);
    this.disconnectTimers.clear();

    this.broadcastChannel?.close();
    for (const c of this.dataConns.values()) c.close();
    for (const c of this.callMediaConns.values()) c.close();
    for (const c of this.incomingCinemaConns.values()) c.close();
    for (const c of this.outgoingCinemaConns.values()) c.close();
    for (const c of this.rendezvousConns.values()) c.close();
    this.rendezvousClient?.close();
    this.rendezvousPeer?.destroy();
    this.peer?.destroy();
    for (const t of this.placeholderTracks) t.stop();

    this.dataConns.clear();
    this.callMediaConns.clear();
    this.incomingCinemaConns.clear();
    this.outgoingCinemaConns.clear();
    this.rendezvousConns.clear();
    this.peers.clear();
    this.knownPeers.clear();
  }
}
