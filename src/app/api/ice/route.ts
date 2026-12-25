import { NextResponse } from "next/server";

const BASE_STUN: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.relay.metered.ca:80" },
];

export async function GET() {
  const iceServers: RTCIceServer[] = [...BASE_STUN];

  // Optional Metered TURN API key (free tier: 20GB/mo)
  const meteredDomain = process.env.METERED_DOMAIN;
  const meteredKey = process.env.METERED_API_KEY;
  if (meteredDomain && meteredKey) {
    try {
      const res = await fetch(
        `https://${meteredDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredKey)}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const dynamicServers = (await res.json()) as RTCIceServer[];
        if (Array.isArray(dynamicServers) && dynamicServers.length > 0) {
          return NextResponse.json({ iceServers: dynamicServers });
        }
      }
    } catch {
      // Fall back to static/STUN below
    }
  }

  // Optional static TURN env vars
  const turnUrl = process.env.TURN_URL;
  const turnUsername = process.env.TURN_USERNAME;
  const turnCredential = process.env.TURN_CREDENTIAL;
  if (turnUrl && turnUsername && turnCredential) {
    iceServers.push({
      urls: turnUrl.split(",").map((u) => u.trim()).filter(Boolean),
      username: turnUsername,
      credential: turnCredential,
    });
  }

  return NextResponse.json({ iceServers });
}
