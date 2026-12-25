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
  updatedAt: number; // Date.now() timestamp when currentTime was measured
  playbackRate: number;
  volume: number; // 0..1.5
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
  name: string;
  micOn: boolean;
  camOn: boolean;
  speaking: boolean;
  isHost: boolean;
}

export interface RemotePeerState {
  peerId: string;
  profile: PeerProfile;
  callStream: MediaStream | null;
  rttMs: number | null;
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
  | { type: "rave-state"; state: RaveRoomState }
  | { type: "rave-cmd"; cmd: RaveRemoteCommand }
  | { type: "subtitles"; payload: SyncedSubtitlePayload | null }
  | { type: "chat"; message: ChatMessage }
  | { type: "reaction"; emoji: string; senderName: string; id: string }
  | { type: "ping"; sentAt: number }
  | { type: "pong"; sentAt: number };

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

/**
 * Optimizes SDP for low-latency 60fps cinema + crisp stereo Opus audio.
 */
function tuneCinemaSdp(sdp: string, isCinema: boolean): string {
  const lines = sdp.split("\r\n");
  const out = lines.map((line) => {
    if (line.startsWith("a=fmtp:") && line.includes("minptime")) {
      const additions = isCinema
        ? "stereo=1;sprop-stereo=1;useinbandfec=1;maxaveragebitrate=128000"
        : "useinbandfec=1;usedtx=1;maxaveragebitrate=48000";
      if (!line.includes("maxaveragebitrate")) {
        return `${line};${additions}`;
      }
    }
    return line;
  });
  return out.join("\r\n");
}

/**
 * Locks RTCRtpSender parameters for high-framerate smooth playback (faster & sharper than Meet/Teams).
 */
async function tuneSenderParameters(
  pc: RTCPeerConnection | undefined,
  isCinema: boolean
) {
  if (!pc) return;
  try {
    const senders = pc.getSenders();
    for (const sender of senders) {
      if (!sender.track) continue;
      if (sender.track.kind === "video") {
        try {
          sender.track.contentHint = "motion";
        } catch {
          // unsupported in some browsers
        }
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.degradationPreference = "maintain-framerate";
        params.encodings[0].maxBitrate = isCinema ? 7_500_000 : 1_400_000;
        params.encodings[0].maxFramerate = isCinema ? 60 : 30;
        await sender.setParameters(params).catch(() => {});
      } else if (sender.track.kind === "audio") {
        try {
          sender.track.contentHint = isCinema ? "music" : "speech";
        } catch {
          // ignore
        }
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        params.encodings[0].maxBitrate = isCinema ? 128_000 : 48_000;
        await sender.setParameters(params).catch(() => {});
      }
    }
  } catch {
    // ignore tuning failure
  }
}

export interface KinoMeshCallbacks {
  onReady: (peerId: string, isHost: boolean) => void;
  onConnectionStatus: (status: "connecting" | "connected" | "reconnecting" | "error", detail?: string) => void;
  onPeersChange: (peers: RemotePeerState[]) => void;
  onRemoteCinemaStream: (stream: MediaStream | null, sharerPeerId: string | null) => void;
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

  private currentRaveState: RaveRoomState | null = null;
  private currentSubtitles: SyncedSubtitlePayload | null = null;

  private broadcastChannel: BroadcastChannel | null = null;
  private statsTimer: number | null = null;
  private pingTimer: number | null = null;
  private prevBytesSent = 0;
  private prevStatsTime = 0;
  private destroyed = false;

  constructor(
    roomCode: string,
    displayName: string,
    callbacks: KinoMeshCallbacks
  ) {
    this.roomCode = roomCode.toUpperCase().replace(/[^A-Z0-9-]/g, "");
    this.hostPeerId = `kino-${this.roomCode.toLowerCase()}-host`;
    this.callbacks = callbacks;
    this.localProfile = {
      peerId: "",
      name: displayName || "Guest",
      micOn: true,
      camOn: true,
      speaking: false,
      isHost: false,
    };
  }

  async connect(localStream: MediaStream | null) {
    this.localCallStream = localStream;
    this.callbacks.onConnectionStatus("connecting", "Opening direct P2P channel...");

    // Dynamic browser-only import of peerjs
    const { default: PeerCtor } = await import("peerjs");

    // Local BroadcastChannel accelerates multi-tab discovery on same machine
    if (typeof BroadcastChannel !== "undefined") {
      this.broadcastChannel = new BroadcastChannel(`kino-room-${this.roomCode}`);
      this.broadcastChannel.onmessage = (ev) => {
        const data = ev.data as { type?: string; peerId?: string };
        if (
          data?.type === "announce" &&
          data.peerId &&
          data.peerId !== this.localPeerId &&
          !this.dataConns.has(data.peerId)
        ) {
          this.connectToPeer(data.peerId);
        }
      };
    }

    const startPeer = (requestedId?: string) => {
      if (this.destroyed) return;
      const peer = requestedId
        ? new PeerCtor(requestedId, {
            debug: 0,
            config: { iceServers: ICE_SERVERS, iceCandidatePoolSize: 4 },
          })
        : new PeerCtor({
            debug: 0,
            config: { iceServers: ICE_SERVERS, iceCandidatePoolSize: 4 },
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

        // Announce over BroadcastChannel for instant local-tab testing
        this.broadcastChannel?.postMessage({ type: "announce", peerId: id });

        // If guest, immediately dial the deterministic room host
        if (!this.isHost) {
          this.connectToPeer(this.hostPeerId);
        }

        this.startTelemetryLoop();
      });

      peer.on("connection", (conn) => {
        this.setupDataConnection(conn);
      });

      peer.on("call", (call) => {
        const kind = (call.metadata as { kind?: string } | undefined)?.kind || "call";
        if (kind === "cinema") {
          // Receive-only answer for incoming cinema/tab share stream
          call.answer();
          call.on("stream", (remoteStream) => {
            this.callbacks.onRemoteCinemaStream(remoteStream, call.peer);
          });
          call.on("close", () => {
            this.callbacks.onRemoteCinemaStream(null, null);
          });
          this.cinemaMediaConns.set(call.peer, call);
        } else {
          // Answer regular webcam/mic call with our local stream (if any)
          call.answer(this.localCallStream ?? undefined, {
            sdpTransform: (sdp: string) => tuneCinemaSdp(sdp, false),
          });
          setTimeout(() => tuneSenderParameters(call.peerConnection, false), 500);
          this.bindIncomingCallStream(call);
        }
      });

      peer.on("error", (err) => {
        if (this.destroyed) return;
        const errType = (err as { type?: string }).type || "";
        if (errType === "unavailable-id" && requestedId === this.hostPeerId) {
          // Room already has a host — seamlessly join as a guest peer!
          peer.destroy();
          const guestId = `kino-${this.roomCode.toLowerCase()}-${Math.random()
            .toString(36)
            .slice(2, 8)}`;
          startPeer(guestId);
          return;
        }
        if (errType === "peer-unavailable") {
          // Host left or hasn't joined yet — stay connected and wait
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

    // First attempt deterministic host ID; auto-falls back to guest if taken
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

    const conn = this.peer.connect(remotePeerId, { reliable: true });
    this.setupDataConnection(conn);

    // Initiate media call if we have a local camera/mic stream
    if (this.localCallStream) {
      this.dialCallStream(remotePeerId);
    }

    // If we are currently sharing a cinema tab/local movie stream, push it too!
    if (this.localCinemaStream) {
      this.dialCinemaStream(remotePeerId, this.localCinemaStream);
    }
  }

  private dialCallStream(remotePeerId: string) {
    if (!this.peer || !this.localCallStream) return;
    if (this.callMediaConns.has(remotePeerId)) return;

    const call = this.peer.call(remotePeerId, this.localCallStream, {
      metadata: { kind: "call" },
      sdpTransform: (sdp: string) => tuneCinemaSdp(sdp, false),
    });
    if (!call) return;
    setTimeout(() => tuneSenderParameters(call.peerConnection, false), 500);
    this.bindIncomingCallStream(call);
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
      metadata: { kind: "cinema" },
      sdpTransform: (sdp: string) => tuneCinemaSdp(sdp, true),
    });
    if (!call) return;
    setTimeout(() => tuneSenderParameters(call.peerConnection, true), 500);
    this.cinemaMediaConns.set(remotePeerId, call);
  }

  private bindIncomingCallStream(call: MediaConnection) {
    this.callMediaConns.set(call.peer, call);
    call.on("stream", (remoteStream) => {
      const existing = this.peers.get(call.peer);
      this.peers.set(call.peer, {
        peerId: call.peer,
        profile: existing?.profile ?? {
          peerId: call.peer,
          name: "Participant",
          micOn: true,
          camOn: true,
          speaking: false,
          isHost: call.peer === this.hostPeerId,
        },
        callStream: remoteStream,
        rttMs: existing?.rttMs ?? null,
      });
      this.emitPeers();
    });

    call.on("close", () => {
      this.callMediaConns.delete(call.peer);
    });
  }

  private setupDataConnection(conn: DataConnection) {
    const remoteId = conn.peer;
    if (remoteId === this.localPeerId) return;

    const handleOpen = () => {
      this.dataConns.set(remoteId, conn);

      if (!this.peers.has(remoteId)) {
        this.peers.set(remoteId, {
          peerId: remoteId,
          profile: {
            peerId: remoteId,
            name: "Joining...",
            micOn: true,
            camOn: true,
            speaking: false,
            isHost: remoteId === this.hostPeerId,
          },
          callStream: null,
          rttMs: null,
        });
        this.emitPeers();
      }

      // Send our profile immediately
      this.sendTo(conn, { type: "hello", profile: this.localProfile });

      // If we are host, send the active mesh roster + current cinema & subtitle state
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

      // Ensure media connections are active
      if (this.localCallStream && !this.callMediaConns.has(remoteId)) {
        this.dialCallStream(remoteId);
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

      switch (msg.type) {
        case "hello":
        case "profile": {
          const prev = this.peers.get(remoteId);
          this.peers.set(remoteId, {
            peerId: remoteId,
            profile: { ...msg.profile, peerId: remoteId },
            callStream: prev?.callStream ?? null,
            rttMs: prev?.rttMs ?? null,
          });
          this.emitPeers();
          break;
        }
        case "roster": {
          for (const pid of msg.peers) {
            if (pid !== this.localPeerId && !this.dataConns.has(pid)) {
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
      this.dataConns.delete(remoteId);
      this.callMediaConns.delete(remoteId);
      this.cinemaMediaConns.delete(remoteId);
      if (this.peers.delete(remoteId)) {
        this.emitPeers();
      }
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

  async replaceCallStream(newStream: MediaStream | null) {
    this.localCallStream = newStream;
    if (!newStream) return;

    const newVideo = newStream.getVideoTracks()[0];
    const newAudio = newStream.getAudioTracks()[0];

    for (const [peerId, call] of this.callMediaConns.entries()) {
      const pc = call.peerConnection;
      if (!pc) continue;
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind === "video" && newVideo) {
          await sender.replaceTrack(newVideo).catch(() => {});
        }
        if (sender.track?.kind === "audio" && newAudio) {
          await sender.replaceTrack(newAudio).catch(() => {});
        }
      }
      if (!pc.getSenders().length) {
        this.dialCallStream(peerId);
      }
    }

    // Dial any peers connected via DataChannel that don't have media yet
    for (const peerId of this.dataConns.keys()) {
      if (!this.callMediaConns.has(peerId)) {
        this.dialCallStream(peerId);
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

    // Lightweight DataChannel ping every 2.5s
    this.pingTimer = window.setInterval(() => {
      this.broadcast({ type: "ping", sentAt: Date.now() });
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
            bitrateKbps = Math.round(((bytesSent - this.prevBytesSent) * 8) / (dt * 1000));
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
    this.destroyed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.statsTimer) clearInterval(this.statsTimer);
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
