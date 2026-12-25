import { NextRequest, NextResponse } from "next/server";
import { parseSubtitles } from "@/lib/subtitleParser";

const ALLOWED_HOSTS = [
  "strem.io",
  "opensubtitles.org",
  "opensubtitles.com",
  "yifysubtitles.ch",
  "yts-subs.com",
];

function isAllowedSubtitleUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    );
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const targetUrl = request.nextUrl.searchParams.get("url");
  if (!targetUrl || !isAllowedSubtitleUrl(targetUrl)) {
    return NextResponse.json(
      { error: "Invalid or unsupported subtitle source URL" },
      { status: 400 }
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(targetUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "KinoCall/1.0 SubtitleFetcher",
      },
      cache: "no-store",
    });

    if (!res.ok) {
      return NextResponse.json(
        { error: `Subtitle server responded with ${res.status}` },
        { status: 502 }
      );
    }

    const buffer = await res.arrayBuffer();
    // Guard against unusually large files (> 4MB)
    if (buffer.byteLength > 4 * 1024 * 1024) {
      return NextResponse.json(
        { error: "Subtitle file exceeds 4MB limit" },
        { status: 413 }
      );
    }

    const rawText = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
    const cues = parseSubtitles(rawText);

    if (cues.length === 0) {
      return NextResponse.json(
        { error: "No valid subtitle cues found in downloaded file" },
        { status: 422 }
      );
    }

    return NextResponse.json({
      cueCount: cues.length,
      duration: cues[cues.length - 1]?.end ?? 0,
      cues,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to fetch subtitle";
    return NextResponse.json({ error: msg }, { status: 504 });
  } finally {
    clearTimeout(timer);
  }
}
