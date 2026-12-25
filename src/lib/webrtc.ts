import type Peer from "peerjs";
import type { DataConnection, MediaConnection } from "peerjs";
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
  | { type: "request-media"; fromPeerId: string }
  | { type: "bye"; peerId: string; clientId: string }
  | { type: "rave-state"; state: RaveRoomState }
  | { type: "rave-cmd"; cmd: RaveRemoteCommand }
  | { type: "subtitles"; payload: SyncedSubtitlePayload | null }
  | { type: "chat"; message: ChatMessage }
  | { type: "reaction"; emoji: string; senderName: string; id: string }
  | { type: "ping"; sentAt: number }
  | { type: "pong"; sentAt: number };

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.relay.metered.ca:80" },
];

function getOrCreateClientId(): string {
  if (typeof window === "undefined") return "srv";
  try {
    let cid = window.localStorage.getItem("kino_client_id");
    if (!cid || !/^[a-z0-9]{6,12}$/.test(cid)) {
      cid = Math.random().toString(36).slice(2, 10);
      window.localStorage.setItem("kino_client_id", cid);
    }
    return cid;
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
}

/**
 * Only tunes high-framerate cinema screen shares after connection is up,
 * keeping mobile webcam codecs untouched and stable.
 */
async function tuneCinemaSender(pc: RTCPeerConnection | undefined) {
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
        params.degradationPreference = "maintain-framerate";
        params.encodings[0].maxBitrate = 7_500_000;
        params.encodings[0].maxFramerate = 60;
        await sender.setParameters(params).catch(() => {});
      } else if (sender.track.kind === "audio") {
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
  private hostPeerId: string;
  private clientId: string;
  private peer: Peer | null = null;
  private localPeerId = "";
  private isHost = false;
  private localProfile: PeerProfile;
  private callbacks: KinoMeshCallbacks;

  private localCallStream: MediaStream | null = null;
  private localCinemaStream: MediaStream | null = null;

  private dataConns = new Map<string, DataConnection>();
  private callMediaConns = new Map<string, MediaConnection>();
  private cinemaMediaConns = new Map<string, MediaConnection>();
  private peers = new Map<string, RemotePeerState>();
  private lastSeenAt = new Map<string, number>();
  private disconnectTimers = new Map<string, number>();

  private currentRaveState: RaveRoomState | null = null;
  private currentSubtitles: SyncedSubtitlePayload | null = null;

  private broadcastChannel: BroadcastChannel | null = null;
  private statsTimer: number | null = null;
  private pingTimer: number | null = null;
  private prevBytesSent = 0;
  private prevStatsTime = 0;
  private destroyed = false;
  private boundPageHide: () => void;

  constructor(
    roomCode: string,
    displayName: string,
    callbacks: KinoMeshCallbacks
  ) {
    this.roomCode = roomCode.toUpperCase().replace(/[^A-Z0-9-]/g, "");
    this.hostPeerId = `kino-${this.roomCode.toLowerCase()}-host`;
    this.clientId = getOrCreateClientId();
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
    this.boundPageHide = this.handlePageUnload.bind(this);
  }

  private handlePageUnload() {
    if (this.destroyed) return;
    this.broadcast({
      type: "bye",
      peerId: this.localPeerId,
      clientId: this.clientId,
    });
    try {
      this.peer?.destroy();
    } catch {
      // ignore
    }
  }

  /**
   * Single-initiator rule prevents WebRTC glare (double-dialing race conditions):
   * - Guest always initiates to Host.
   * - Host answers joining Guests instead of dialing back simultaneously.
   * - Between two Guests, the lexicographically smaller peerId initiates.
   */
  private shouldInitiateTo(remotePeerId: string): boolean {
    if (remotePeerId === this.hostPeerId) return true;
    if (this.isHost) return false;
    return this.localPeerId < remotePeerId;
  }

  /**
   * Evicts any stale peer entry belonging to the same browser/device (clientId)
   * when that user reloads the page on mobile or desktop.
   */
  private evictDuplicateClient(clientId: string, keepPeerId: string) {
    if (!clientId) return;
    for (const [existingPeerId, state] of this.peers.entries()) {
      if (existingPeerId !== keepPeerId && state.profile.clientId === clientId) {
        this.removePeer(existingPeerId);
      }
    }
  }

  private removePeer(remoteId: string) {
    const timer = this.disconnectTimers.get(remoteId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.disconnectTimers.delete(remoteId);
    }

    const dc = this.dataConns.get(remoteId);
    if (dc) {
      this.dataConns.delete(remoteId);
      try {
        dc.close();
      } catch {
        // ignore
      }
    }

    const mc = this.callMediaConns.get(remoteId);
    if (mc) {
      this.callMediaConns.delete(remoteId);
      try {
        mc.close();
      } catch {
        // ignore
      }
    }

    const cc = this.cinemaMediaConns.get(remoteId);
    if (cc) {
      this.cinemaMediaConns.delete(remoteId);
      try {
        cc.close();
      } catch {
        // ignore
      }
      if (this.currentRaveState?.sharerPeerId === remoteId) {
        this.callbacks.onRemoteCinemaStream(null, null);
      }
    }

    this.lastSeenAt.delete(remoteId);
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
    pc: RTCPeerConnection | undefined,
    isMedia: boolean
  ) {
    if (!pc) return;
    let restarted = false;

    const handleState = () => {
      if (this.destroyed) return;
      const ice = pc.iceConnectionState;
      const conn = pc.connectionState;

      if (ice === "connected" || ice === "completed" || conn === "connected") {
        const pendingTimer = this.disconnectTimers.get(remoteId);
        if (pendingTimer !== undefined) {
          clearTimeout(pendingTimer);
          this.disconnectTimers.delete(remoteId);
        }
        this.lastSeenAt.set(remoteId, Date.now());
        this.updatePeerIceStatus(remoteId, "connected");
        return;
      }

      if (ice === "checking" || ice === "new") {
        this.updatePeerIceStatus(remoteId, "connecting");
        return;
      }

      if (ice === "disconnected" || conn === "disconnected") {
        this.updatePeerIceStatus(remoteId, "reconnecting");
        if (!this.disconnectTimers.has(remoteId)) {
          const t = window.setTimeout(() => {
            this.disconnectTimers.delete(remoteId);
            if (
              pc.iceConnectionState === "disconnected" ||
              pc.iceConnectionState === "failed" ||
              pc.iceConnectionState === "closed" ||
              pc.connectionState === "disconnected" ||
              pc.connectionState === "failed"
            ) {
              this.removePeer(remoteId);
            }
          }, 5500);
          this.disconnectTimers.set(remoteId, t);
        }
        return;
      }

      if (ice === "failed" || conn === "failed") {
        if (!restarted && isMedia && typeof pc.restartIce === "function") {
          restarted = true;
          this.updatePeerIceStatus(remoteId, "reconnecting");
          try {
            pc.restartIce();
          } catch {
            // ignore
          }
          if (!this.disconnectTimers.has(remoteId)) {
            const t = window.setTimeout(() => {
              this.disconnectTimers.delete(remoteId);
              if (
                pc.iceConnectionState === "failed" ||
                pc.connectionState === "failed"
              ) {
                this.updatePeerIceStatus(remoteId, "failed");
              }
            }, 6000);
            this.disconnectTimers.set(remoteId, t);
          }
        } else {
          this.updatePeerIceStatus(remoteId, "failed");
        }
        return;
      }

      if (ice === "closed" || conn === "closed") {
        this.removePeer(remoteId);
      }
    };

    pc.addEventListener("iceconnectionstatechange", handleState);
    pc.addEventListener("connectionstatechange", handleState);
  }

  private async loadIceServers(): Promise<RTCIceServer[]> {
    try {
      const res = await fetch("/api/ice", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as { iceServers?: RTCIceServer[] };
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          return data.iceServers;
        }
      }
    } catch {
      // Fallback to default STUN list
    }
    return DEFAULT_ICE_SERVERS;
  }

  async connect(localStream: MediaStream | null) {
    this.localCallStream = localStream;
    this.callbacks.onConnectionStatus("connecting", "Opening direct P2P channel...");

    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", this.boundPageHide);
      window.addEventListener("beforeunload", this.boundPageHide);
    }

    const [{ default: PeerCtor }, iceServers] = await Promise.all([
      import("peerjs"),
      this.loadIceServers(),
    ]);

    if (this.destroyed) return;

    if (typeof BroadcastChannel !== "undefined") {
      this.broadcastChannel = new BroadcastChannel(`kino-room-${this.roomCode}`);
      this.broadcastChannel.onmessage = (ev) => {
        const data = ev.data as { type?: string; peerId?: string };
        if (
          data?.type === "announce" &&
          data.peerId &&
          data.peerId !== this.localPeerId &&
          !this.dataConns.has(data.peerId) &&
          this.shouldInitiateTo(data.peerId)
        ) {
          this.connectToPeer(data.peerId);
        }
      };
    }

    const startPeer = (requestedId: string) => {
      if (this.destroyed) return;
      const peer = new PeerCtor(requestedId, {
        debug: 0,
        config: { iceServers, iceCandidatePoolSize: 4 },
      });

      this.peer = peer;

      peer.on("open", (id) => {
        if (this.destroyed) return;
        this.localPeerId = id;
        this.isHost = id === this.hostPeerId;
        this.localProfile = {
          ...this.localProfile,
          peerId: id,
          isHost: this.isHost,
        };
        this.callbacks.onReady(id, this.isHost);
        this.callbacks.onConnectionStatus(
          "connected",
          this.isHost ? "Room Host · P2P Ready" : "Connected · Direct P2P"
        );

        this.broadcastChannel?.postMessage({ type: "announce", peerId: id });

        if (!this.isHost) {
          this.connectToPeer(this.hostPeerId);
        }

        this.startTelemetryLoop();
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
          call.answer();
          call.on("stream", (remoteStream) => {
            const fresh = new MediaStream(remoteStream.getTracks());
            this.callbacks.onRemoteCinemaStream(fresh, call.peer);
          });
          call.on("close", () => {
            this.cinemaMediaConns.delete(call.peer);
            this.callbacks.onRemoteCinemaStream(null, null);
          });
          this.cinemaMediaConns.set(call.peer, call);
          return;
        }

        // Evict any previous stale session from the same device (e.g. mobile reload)
        if (meta.profile?.clientId) {
          this.evictDuplicateClient(meta.profile.clientId, call.peer);
        }

        // Answer incoming media call cleanly without mutating mobile SDP
        call.answer(this.localCallStream ?? undefined);
        this.bindCallConnection(call, meta.profile);
      });

      peer.on("error", (err) => {
        if (this.destroyed) return;
        const errType = (err as { type?: string }).type || "";
        if (errType === "unavailable-id" && requestedId === this.hostPeerId) {
          peer.destroy();
          const guestId = `kino-${this.roomCode.toLowerCase()}-${this.clientId}-${Math.random()
            .toString(36)
            .slice(2, 6)}`;
          startPeer(guestId);
          return;
        }
        if (errType === "peer-unavailable") {
          return;
        }
        if (errType === "network" || errType === "disconnected") {
          this.callbacks.onConnectionStatus("reconnecting", "Reconnecting signaling...");
          if (peer.disconnected && !peer.destroyed) {
            try {
              peer.reconnect();
            } catch {
              // ignore
            }
          }
          return;
        }
        this.callbacks.onConnectionStatus("error", err.message || "Signaling error");
      });

      peer.on("disconnected", () => {
        if (this.destroyed) return;
        this.callbacks.onConnectionStatus("reconnecting", "Restoring P2P link...");
        setTimeout(() => {
          if (
            !this.destroyed &&
            this.peer &&
            !this.peer.destroyed &&
            this.peer.disconnected
          ) {
            try {
              this.peer.reconnect();
            } catch {
              // ignore
            }
          }
        }, 1200);
      });
    };

    startPeer(this.hostPeerId);
  }

  private connectToPeer(remotePeerId: string) {
    if (
      !this.peer ||
      this.peer.destroyed ||
      remotePeerId === this.localPeerId ||
      this.dataConns.has(remotePeerId)
    ) {
      return;
    }

    const conn = this.peer.connect(remotePeerId, {
      reliable: true,
      metadata: { profile: this.localProfile },
    });
    this.setupDataConnection(conn);

    // Single-initiator: only the initiator places the media call
    if (this.localCallStream && !this.callMediaConns.has(remotePeerId)) {
      this.dialCallStream(remotePeerId);
    }

    if (this.localCinemaStream) {
      this.dialCinemaStream(remotePeerId, this.localCinemaStream);
    }
  }

  private dialCallStream(remotePeerId: string) {
    if (!this.peer || !this.localCallStream) return;
    const prevCall = this.callMediaConns.get(remotePeerId);
    if (prevCall) {
      try {
        prevCall.close();
      } catch {
        // ignore
      }
      this.callMediaConns.delete(remotePeerId);
    }

    const call = this.peer.call(remotePeerId, this.localCallStream, {
      metadata: { kind: "call", profile: this.localProfile },
    });
    if (!call) return;
    this.bindCallConnection(call);
  }

  private dialCinemaStream(remotePeerId: string, stream: MediaStream) {
    if (!this.peer || remotePeerId === this.localPeerId) return;
    const existing = this.cinemaMediaConns.get(remotePeerId);
    if (existing) {
      try {
        existing.close();
      } catch {
        // ignore
      }
    }
    const call = this.peer.call(remotePeerId, stream, {
      metadata: { kind: "cinema", profile: this.localProfile },
    });
    if (!call) return;
    call.peerConnection?.addEventListener("connectionstatechange", () => {
      if (call.peerConnection?.connectionState === "connected") {
        tuneCinemaSender(call.peerConnection);
      }
    });
    this.cinemaMediaConns.set(remotePeerId, call);
  }

  private bindCallConnection(call: MediaConnection, initialProfile?: PeerProfile) {
    const remoteId = call.peer;

    // Close superseded call for same peer if one existed
    const existingCall = this.callMediaConns.get(remoteId);
    if (existingCall && existingCall !== call) {
      try {
        existingCall.close();
      } catch {
        // ignore
      }
    }
    this.callMediaConns.set(remoteId, call);
    this.lastSeenAt.set(remoteId, Date.now());
    this.watchPeerConnection(remoteId, call.peerConnection, true);

    const publishStream = (remoteStream: MediaStream) => {
      if (this.destroyed) return;
      const existing = this.peers.get(remoteId);
      const profile: PeerProfile = existing?.profile ??
        initialProfile ?? {
          peerId: remoteId,
          clientId: "",
          name: "Connecting...",
          micOn: true,
          camOn: true,
          speaking: false,
          isHost: remoteId === this.hostPeerId,
        };

      if (profile.clientId) {
        this.evictDuplicateClient(profile.clientId, remoteId);
      }

      // Create a fresh MediaStream wrapper so React always re-binds when video track arrives after audio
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
      if (this.callMediaConns.get(remoteId) === call) {
        this.callMediaConns.delete(remoteId);
      }
      // If DataChannel isn't alive either, remove the peer tile completely
      const dc = this.dataConns.get(remoteId);
      if (!dc || !dc.open) {
        this.removePeer(remoteId);
      }
    });

    call.on("error", () => {
      this.updatePeerIceStatus(remoteId, "failed");
    });
  }

  private setupDataConnection(conn: DataConnection) {
    const remoteId = conn.peer;
    if (remoteId === this.localPeerId) return;

    const metaProfile = (conn.metadata as { profile?: PeerProfile } | undefined)?.profile;
    if (metaProfile?.clientId) {
      this.evictDuplicateClient(metaProfile.clientId, remoteId);
    }

    this.watchPeerConnection(remoteId, conn.peerConnection, false);

    const handleOpen = () => {
      if (this.destroyed) return;
      this.dataConns.set(remoteId, conn);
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
                isHost: remoteId === this.hostPeerId,
              },
          callStream: null,
          rttMs: null,
          iceStatus: "connecting",
        });
        this.emitPeers();
      }

      // Immediately announce our full profile
      this.sendTo(conn, { type: "hello", profile: this.localProfile });

      // If we are receive-only (no local mic/cam), ask the remote peer to dial us with their media!
      if (!this.localCallStream && !this.callMediaConns.has(remoteId)) {
        this.sendTo(conn, { type: "request-media", fromPeerId: this.localPeerId });
      }

      if (this.isHost) {
        const peerIds = Array.from(this.dataConns.keys());
        this.sendTo(conn, { type: "roster", peers: peerIds });
      }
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
        case "request-media": {
          if (this.localCallStream && !this.callMediaConns.has(remoteId)) {
            this.dialCallStream(remoteId);
          }
          break;
        }
        case "bye": {
          this.removePeer(remoteId);
          if (msg.clientId) {
            this.evictDuplicateClient(msg.clientId, "");
          }
          break;
        }
        case "roster": {
          for (const pid of msg.peers) {
            if (
              pid !== this.localPeerId &&
              !this.dataConns.has(pid) &&
              this.shouldInitiateTo(pid)
            ) {
              this.connectToPeer(pid);
            }
          }
          break;
        }
        case "rave-state": {
          this.currentRaveState = msg.state;
          this.callbacks.onRaveState(msg.state);
          break;
        }
        case "rave-cmd": {
          this.callbacks.onRaveCommand(msg.cmd);
          break;
        }
        case "subtitles": {
          this.currentSubtitles = msg.payload;
          this.callbacks.onSubtitlesSync(msg.payload);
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
          this.sendTo(conn, { type: "pong", sentAt: msg.sentAt });
          break;
        }
        case "pong": {
          const rtt = Math.max(1, Math.round(Date.now() - msg.sentAt));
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
      this.removePeer(remoteId);
    };

    conn.on("close", handleLeave);
    conn.on("error", handleLeave);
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

  startCinemaStreamBroadcast(stream: MediaStream) {
    this.localCinemaStream = stream;
    for (const peerId of this.dataConns.keys()) {
      this.dialCinemaStream(peerId, stream);
    }
  }

  stopCinemaStreamBroadcast() {
    this.localCinemaStream = null;
    for (const call of this.cinemaMediaConns.values()) {
      try {
        call.close();
      } catch {
        // ignore
      }
    }
    this.cinemaMediaConns.clear();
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

  private startTelemetryLoop() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);

    // Heartbeat + dead-peer sweeper every 2.5s
    this.pingTimer = window.setInterval(() => {
      const now = Date.now();
      this.broadcast({ type: "ping", sentAt: now });

      // Evict ghost peers that never completed handshake or silently disappeared (e.g. mobile crash/reload)
      for (const peerId of Array.from(this.peers.keys())) {
        const last = this.lastSeenAt.get(peerId) ?? 0;
        const callPc = this.callMediaConns.get(peerId)?.peerConnection;
        const iceConnected =
          callPc?.iceConnectionState === "connected" ||
          callPc?.iceConnectionState === "completed";
        const dcOpen = Boolean(this.dataConns.get(peerId)?.open);

        if (!iceConnected && !dcOpen && now - last > 10000) {
          this.removePeer(peerId);
        } else if (dcOpen && now - last > 9000) {
          // Open channel stopped responding to pings
          this.removePeer(peerId);
        }
      }
    }, 2500);

    // Real RTCPeerConnection.getStats() telemetry every 1.6s
    this.statsTimer = window.setInterval(async () => {
      const sampleConn =
        Array.from(this.cinemaMediaConns.values())[0] ||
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
          fps: this.localCinemaStream ? 60 : this.localCallStream ? 30 : 0,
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
          fps: fps || (this.localCinemaStream ? 60 : 30),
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
      window.removeEventListener("beforeunload", this.boundPageHide);
    }
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    for (const t of this.disconnectTimers.values()) clearTimeout(t);
    this.disconnectTimers.clear();
    this.broadcastChannel?.close();
    for (const c of this.dataConns.values()) c.close();
    for (const c of this.callMediaConns.values()) c.close();
    for (const c of this.cinemaMediaConns.values()) c.close();
    this.peer?.destroy();
    this.dataConns.clear();
    this.callMediaConns.clear();
    this.cinemaMediaConns.clear();
    this.peers.clear();
  }
}
