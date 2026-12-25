import { NextRequest, NextResponse } from "next/server";

function extractYouTubeId(input: string): string | null {
  try {
    const url = new URL(input);
    const host = url.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "youtu.be") {
      return url.pathname.slice(1).split("/")[0] || null;
    }
    if (
      host === "youtube.com" ||
      host === "m.youtube.com" ||
      host === "music.youtube.com"
    ) {
      if (url.pathname === "/watch") return url.searchParams.get("v");
      if (url.pathname.startsWith("/shorts/")) {
        return url.pathname.split("/")[2] || null;
      }
      if (url.pathname.startsWith("/embed/")) {
        return url.pathname.split("/")[2] || null;
      }
      if (url.pathname.startsWith("/live/")) {
        return url.pathname.split("/")[2] || null;
      }
    }
  } catch {
    if (/^[a-zA-Z0-9_-]{11}$/.test(input.trim())) {
      return input.trim();
    }
  }
  return null;
}

export async function GET(request: NextRequest) {
  const rawUrl = (request.nextUrl.searchParams.get("url") || "").trim();
  if (!rawUrl) {
    return NextResponse.json({ error: "Missing url parameter" }, { status: 400 });
  }

  const ytId = extractYouTubeId(rawUrl);
  if (ytId) {
    const watchUrl = `https://www.youtube.com/watch?v=${ytId}`;
    try {
      const res = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        return NextResponse.json({
          provider: "youtube",
          videoId: ytId,
          url: watchUrl,
          title: data.title || "YouTube Video",
          author: data.author_name || "",
          thumbnail:
            data.thumbnail_url || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
        });
      }
    } catch {
      // Fallback below
    }

    return NextResponse.json({
      provider: "youtube",
      videoId: ytId,
      url: watchUrl,
      title: "YouTube Video",
      author: "",
      thumbnail: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
    });
  }

  return NextResponse.json({
    provider: "direct",
    url: rawUrl,
    title: rawUrl.split("/").pop()?.split("?")[0] || "Direct Stream",
  });
}
