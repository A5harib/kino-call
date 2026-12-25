import { NextRequest, NextResponse } from "next/server";

const LANGUAGE_MAP: Record<string, string> = {
  eng: "English",
  spa: "Spanish",
  fre: "French",
  fra: "French",
  ger: "German",
  deu: "German",
  ita: "Italian",
  por: "Portuguese",
  pob: "Portuguese (BR)",
  ara: "Arabic",
  hin: "Hindi",
  urd: "Urdu",
  jpn: "Japanese",
  kor: "Korean",
  chi: "Chinese",
  zho: "Chinese",
  rus: "Russian",
  tur: "Turkish",
  dut: "Dutch",
  nld: "Dutch",
  pol: "Polish",
  swe: "Swedish",
  ind: "Indonesian",
  vie: "Vietnamese",
  tha: "Thai",
};

interface CinemetaItem {
  id?: string;
  imdb_id?: string;
  name?: string;
  releaseInfo?: string;
  poster?: string;
  type?: string;
  description?: string;
}

interface StremioSubtitle {
  id?: string;
  url?: string;
  lang?: string;
  SubEncoding?: string;
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "KinoCall/1.0 SubtitleDirectory",
        Accept: "application/json",
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const query = (searchParams.get("q") || "").trim();
  const imdbId = (searchParams.get("imdbId") || "").trim();
  const mediaType = searchParams.get("type") === "series" ? "series" : "movie";
  const season = parseInt(searchParams.get("season") || "1", 10) || 1;
  const episode = parseInt(searchParams.get("episode") || "1", 10) || 1;
  const preferredLang = (searchParams.get("lang") || "eng").toLowerCase();

  // Mode 1: Fetch available subtitle files for a specific IMDb ID
  if (imdbId && /^tt\d{5,10}$/.test(imdbId)) {
    const resourceId =
      mediaType === "series" ? `${imdbId}:${season}:${episode}` : imdbId;
    const url = `https://opensubtitles-v3.strem.io/subtitles/${mediaType}/${encodeURIComponent(resourceId)}.json`;
    const data = await fetchJsonSafe<{ subtitles?: StremioSubtitle[] }>(url, 9000);

    const rawSubs = data?.subtitles ?? [];
    const seenUrls = new Set<string>();

    const tracks = rawSubs
      .filter((s) => s.url && !seenUrls.has(s.url) && (seenUrls.add(s.url), true))
      .map((s, idx) => {
        const langCode = (s.lang || "und").toLowerCase();
        return {
          id: s.id || `sub-${idx}`,
          lang: langCode,
          langName: LANGUAGE_MAP[langCode] || langCode.toUpperCase(),
          url: s.url!,
          source: "OpenSubtitles v3",
        };
      });

    // Prioritize preferred language + English, limit per language for crisp UI
    tracks.sort((a, b) => {
      const score = (lang: string) =>
        lang === preferredLang ? 0 : lang === "eng" ? 1 : 2;
      return score(a.lang) - score(b.lang);
    });

    // Keep top 40 diverse tracks (up to 8 per language)
    const langCounts = new Map<string, number>();
    const curated = [];
    for (const t of tracks) {
      const count = langCounts.get(t.lang) ?? 0;
      const cap = t.lang === preferredLang || t.lang === "eng" ? 8 : 3;
      if (count < cap) {
        langCounts.set(t.lang, count + 1);
        curated.push(t);
      }
      if (curated.length >= 45) break;
    }

    return NextResponse.json({
      imdbId,
      type: mediaType,
      season: mediaType === "series" ? season : undefined,
      episode: mediaType === "series" ? episode : undefined,
      totalFound: rawSubs.length,
      subtitles: curated,
    });
  }

  // Mode 2: Search movies & series across Cinemeta directory
  if (!query) {
    return NextResponse.json({ results: [] });
  }

  const encoded = encodeURIComponent(query);
  const [moviesRes, seriesRes] = await Promise.all([
    fetchJsonSafe<{ metas?: CinemetaItem[] }>(
      `https://v3-cinemeta.strem.io/catalog/movie/top/search=${encoded}.json`
    ),
    fetchJsonSafe<{ metas?: CinemetaItem[] }>(
      `https://v3-cinemeta.strem.io/catalog/series/top/search=${encoded}.json`
    ),
  ]);

  const combined = [
    ...(moviesRes?.metas ?? []).slice(0, 8).map((m) => ({
      imdbId: m.imdb_id || m.id || "",
      title: m.name || "Untitled",
      year: m.releaseInfo || "",
      type: "movie" as const,
      poster: m.poster || "",
      description: m.description || "",
    })),
    ...(seriesRes?.metas ?? []).slice(0, 6).map((s) => ({
      imdbId: s.imdb_id || s.id || "",
      title: s.name || "Untitled",
      year: s.releaseInfo || "",
      type: "series" as const,
      poster: s.poster || "",
      description: s.description || "",
    })),
  ].filter((item) => /^tt\d{5,10}$/.test(item.imdbId));

  // Rank exact/prefix matches first
  const qLower = query.toLowerCase();
  combined.sort((a, b) => {
    const aExact = a.title.toLowerCase() === qLower ? 0 : a.title.toLowerCase().startsWith(qLower) ? 1 : 2;
    const bExact = b.title.toLowerCase() === qLower ? 0 : b.title.toLowerCase().startsWith(qLower) ? 1 : 2;
    return aExact - bExact;
  });

  return NextResponse.json({
    query,
    results: combined.slice(0, 12),
  });
}
