"use client";

import { useRef, useState } from "react";
import {
  Captions,
  Check,
  Cpu,
  FileUp,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  formatTimecode,
  parseSubtitles,
  type SubtitleCue,
} from "@/lib/subtitleParser";
import type { VoiceSyncUpdate } from "@/lib/voiceSync";

interface MediaSearchResult {
  imdbId: string;
  title: string;
  year: string;
  type: "movie" | "series";
  poster: string;
}

interface SubtitleTrackItem {
  id: string;
  lang: string;
  langName: string;
  url: string;
  source: string;
}

interface SubtitleDrawerProps {
  open: boolean;
  onClose: () => void;
  defaultQuery: string;
  activeSubTitle: string;
  activeLangName: string;
  cueCount: number;
  offsetSeconds: number;
  fontSize: "sm" | "md" | "lg";
  subtitlesEnabled: boolean;
  voiceSyncEnabled: boolean;
  voiceSyncState: VoiceSyncUpdate;
  canVoiceSync: boolean;
  onToggleSubtitles: () => void;
  onLoadSubtitles: (cues: SubtitleCue[], title: string, langName: string) => void;
  onClearSubtitles: () => void;
  onChangeOffset: (deltaSeconds: number) => void;
  onChangeFontSize: (size: "sm" | "md" | "lg") => void;
  onToggleVoiceSync: () => void;
  onTriggerVoiceSyncNow: () => void;
}

export function SubtitleDrawer({
  open,
  onClose,
  defaultQuery,
  activeSubTitle,
  activeLangName,
  cueCount,
  offsetSeconds,
  fontSize,
  subtitlesEnabled,
  voiceSyncEnabled,
  voiceSyncState,
  canVoiceSync,
  onToggleSubtitles,
  onLoadSubtitles,
  onClearSubtitles,
  onChangeOffset,
  onChangeFontSize,
  onToggleVoiceSync,
  onTriggerVoiceSyncNow,
}: SubtitleDrawerProps) {
  const [queryOverride, setQueryOverride] = useState<string | null>(null);
  const query = queryOverride ?? defaultQuery;
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<MediaSearchResult[]>([]);
  const [selectedMedia, setSelectedMedia] = useState<MediaSearchResult | null>(null);
  const [season, setSeason] = useState(1);
  const [episode, setEpisode] = useState(1);
  const [loadingTracks, setLoadingTracks] = useState(false);
  const [tracks, setTracks] = useState<SubtitleTrackItem[]>([]);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setErrorMsg("");
    setSelectedMedia(null);
    setTracks([]);
    try {
      const res = await fetch(`/api/subtitles/search?q=${encodeURIComponent(q)}`);
      const data = (await res.json()) as { results?: MediaSearchResult[] };
      setResults(data.results || []);
      if (!data.results?.length) {
        setErrorMsg("No matching movies or shows found. Try a shorter title.");
      }
    } catch {
      setErrorMsg("Subtitle directory search failed. Try again.");
    } finally {
      setSearching(false);
    }
  };

  const fetchTracksForMedia = async (
    media: MediaSearchResult,
    s = season,
    ep = episode
  ) => {
    setSelectedMedia(media);
    setLoadingTracks(true);
    setErrorMsg("");
    try {
      const params = new URLSearchParams({
        imdbId: media.imdbId,
        type: media.type,
        season: String(s),
        episode: String(ep),
      });
      const res = await fetch(`/api/subtitles/search?${params.toString()}`);
      const data = (await res.json()) as {
        subtitles?: SubtitleTrackItem[];
        totalFound?: number;
      };
      setTracks(data.subtitles || []);
      if (!data.subtitles?.length) {
        setErrorMsg("No subtitles available for this title/episode.");
      }
    } catch {
      setErrorMsg("Could not fetch tracks from OpenSubtitles v3.");
    } finally {
      setLoadingTracks(false);
    }
  };

  const handleDownloadTrack = async (track: SubtitleTrackItem) => {
    setDownloadingId(track.id);
    setErrorMsg("");
    try {
      const res = await fetch(
        `/api/subtitles/fetch?url=${encodeURIComponent(track.url)}`
      );
      const data = (await res.json()) as {
        cues?: SubtitleCue[];
        error?: string;
      };
      if (!res.ok || !data.cues?.length) {
        setErrorMsg(data.error || "Failed to load subtitle track.");
        return;
      }
      const labelTitle = selectedMedia
        ? selectedMedia.type === "series"
          ? `${selectedMedia.title} S${season}E${episode}`
          : selectedMedia.title
        : "Online Subtitles";
      onLoadSubtitles(data.cues, labelTitle, track.langName);
    } catch {
      setErrorMsg("Network error downloading subtitle file.");
    } finally {
      setDownloadingId(null);
    }
  };

  const handleLocalFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg("");
    const text = await file.text();
    const cues = parseSubtitles(text);
    if (cues.length === 0) {
      setErrorMsg("Could not parse cues from that file. Use .srt, .vtt, or .ass.");
      return;
    }
    onLoadSubtitles(cues, file.name.replace(/\.(srt|vtt|ass)$/i, ""), "Local File");
    e.target.value = "";
  };

  return (
    <aside
      aria-label="Subtitles and voice auto-sync"
      className="fixed inset-y-0 right-0 z-50 w-full max-w-md bg-[#101216]/98 backdrop-blur-xl border-l border-white/[0.09] shadow-2xl flex flex-col"
    >
      {/* Header */}
      <div className="px-5 h-14 border-b border-white/[0.08] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <Captions className="w-4 h-4 text-amber-400" />
          <h2 className="text-sm font-semibold text-white">
            Subtitles &amp; Voice Sync
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close subtitle panel"
          className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center text-zinc-400 hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {/* In-Browser Tiny Voice Model Sync Card */}
        <section className="p-4 rounded-xl bg-[#08090B] border border-white/[0.08] space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-emerald-400" />
              <span className="text-xs font-semibold text-white">
                AI Voice Auto-Sync
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                whisper-tiny.en
              </span>
            </div>

            <button
              type="button"
              onClick={onToggleVoiceSync}
              disabled={!canVoiceSync}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                voiceSyncEnabled
                  ? "bg-emerald-500 text-[#08090B] font-semibold"
                  : "bg-white/[0.08] hover:bg-white/[0.14] text-zinc-200"
              }`}
            >
              {voiceSyncEnabled ? "Active" : "Enable"}
            </button>
          </div>

          <p className="text-[11px] text-zinc-400 leading-relaxed">
            Listens to the shared tab or movie audio in a background Web Worker,
            matches spoken lines against the loaded subtitles, and locks the
            clock automatically.
          </p>

          {!canVoiceSync && (
            <p className="text-[11px] font-mono text-amber-400/90">
              Share a tab with audio or load a local movie to attach voice sync.
            </p>
          )}

          {voiceSyncEnabled && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-zinc-300 truncate">
                  {voiceSyncState.message}
                </span>
                <span className="text-zinc-500 uppercase shrink-0 ml-2">
                  {voiceSyncState.device}
                </span>
              </div>

              {voiceSyncState.status === "loading" && (
                <div className="w-full h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
                  <div
                    className="h-full bg-amber-400 transition-all duration-300"
                    style={{ width: `${Math.max(6, voiceSyncState.progress)}%` }}
                  />
                </div>
              )}

              {voiceSyncState.heardText && (
                <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/[0.06] space-y-1 text-[11px]">
                  <div className="flex items-center justify-between text-zinc-500 font-mono">
                    <span>Heard dialogue</span>
                    {voiceSyncState.estimatedTime !== null && (
                      <span className="text-emerald-400">
                        Lock @ {formatTimecode(voiceSyncState.estimatedTime)}
                      </span>
                    )}
                  </div>
                  <p className="text-zinc-200 italic line-clamp-2">
                    &quot;{voiceSyncState.heardText}&quot;
                  </p>
                </div>
              )}

              <button
                type="button"
                onClick={onTriggerVoiceSyncNow}
                className="w-full h-8 rounded-lg bg-white/[0.06] hover:bg-white/[0.11] text-xs font-medium text-zinc-200 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Re-sync voice now
              </button>
            </div>
          )}
        </section>

        {/* Active Loaded Subtitles Controls */}
        {cueCount > 0 && (
          <section className="p-4 rounded-xl bg-amber-500/[0.07] border border-amber-500/25 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">
                  {activeSubTitle}
                </p>
                <p className="text-[11px] font-mono text-amber-300/80 mt-0.5">
                  {activeLangName} · {cueCount} cues · Synced to room
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={onToggleSubtitles}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                    subtitlesEnabled
                      ? "bg-amber-500 text-[#08090B]"
                      : "bg-white/10 text-zinc-300"
                  }`}
                >
                  {subtitlesEnabled ? "On" : "Off"}
                </button>
                <button
                  type="button"
                  onClick={onClearSubtitles}
                  aria-label="Remove subtitles"
                  className="p-1.5 rounded-md hover:bg-red-500/20 text-zinc-400 hover:text-red-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Timing Nudge & Font Size */}
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.08]">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-mono text-zinc-400">
                  Offset
                </span>
                <button
                  type="button"
                  onClick={() => onChangeOffset(-0.5)}
                  className="w-7 h-7 rounded-md bg-white/[0.07] hover:bg-white/[0.14] flex items-center justify-center text-white cursor-pointer"
                  title="Earlier by 0.5s"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="text-xs font-mono text-white w-12 text-center">
                  {offsetSeconds >= 0 ? "+" : ""}
                  {offsetSeconds.toFixed(1)}s
                </span>
                <button
                  type="button"
                  onClick={() => onChangeOffset(0.5)}
                  className="w-7 h-7 rounded-md bg-white/[0.07] hover:bg-white/[0.14] flex items-center justify-center text-white cursor-pointer"
                  title="Later by 0.5s"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <div className="flex items-center gap-1 bg-black/40 p-0.5 rounded-lg border border-white/[0.08]">
                {(["sm", "md", "lg"] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => onChangeFontSize(sz)}
                    className={`px-2 py-0.5 rounded text-[11px] uppercase font-mono cursor-pointer ${
                      fontSize === sz
                        ? "bg-white/15 text-white"
                        : "text-zinc-500 hover:text-zinc-300"
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* Online Directory Search */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-mono uppercase tracking-wider text-zinc-400">
              Online directory (OpenSubtitles v3)
            </h3>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-xs text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              Upload .srt
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".srt,.vtt,.ass,.ssa"
              onChange={handleLocalFile}
              className="hidden"
            />
          </div>

          <form onSubmit={handleSearch} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQueryOverride(e.target.value)}
                placeholder="Search movie or show (e.g. Interstellar)"
                className="w-full h-10 pl-9 pr-3 rounded-xl bg-[#08090B] border border-white/[0.1] text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-amber-500/70"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="h-10 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#08090B] font-semibold text-xs cursor-pointer disabled:opacity-50"
            >
              {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : "Search"}
            </button>
          </form>

          {errorMsg && (
            <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
              {errorMsg}
            </p>
          )}

          {/* Selected Title Track List */}
          {selectedMedia ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 p-3 rounded-xl bg-white/[0.04] border border-white/[0.08]">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">
                    {selectedMedia.title}
                  </p>
                  <p className="text-[11px] font-mono text-zinc-400">
                    {selectedMedia.year} · {selectedMedia.imdbId}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMedia(null);
                    setTracks([]);
                  }}
                  className="text-xs text-zinc-400 hover:text-white cursor-pointer"
                >
                  Back
                </button>
              </div>

              {selectedMedia.type === "series" && (
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-zinc-400">
                    S
                    <input
                      type="number"
                      min={1}
                      max={40}
                      value={season}
                      onChange={(e) => setSeason(Math.max(1, Number(e.target.value) || 1))}
                      className="w-14 h-8 px-2 rounded-lg bg-[#08090B] border border-white/[0.1] text-white font-mono text-xs"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-zinc-400">
                    E
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={episode}
                      onChange={(e) => setEpisode(Math.max(1, Number(e.target.value) || 1))}
                      className="w-14 h-8 px-2 rounded-lg bg-[#08090B] border border-white/[0.1] text-white font-mono text-xs"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => fetchTracksForMedia(selectedMedia, season, episode)}
                    className="h-8 px-3 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-xs text-white cursor-pointer"
                  >
                    Load Episode
                  </button>
                </div>
              )}

              {loadingTracks ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-zinc-400 font-mono">
                  <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                  Querying subtitle directory...
                </div>
              ) : (
                <div className="space-y-1.5">
                  {tracks.map((track, idx) => (
                    <button
                      key={track.id}
                      type="button"
                      onClick={() => handleDownloadTrack(track)}
                      disabled={downloadingId !== null}
                      className="w-full px-3 py-2.5 rounded-xl bg-[#08090B] hover:bg-white/[0.06] border border-white/[0.07] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-white truncate">
                          {track.langName} #{idx + 1}
                        </p>
                        <p className="text-[10px] font-mono text-zinc-500">
                          {track.source} · {track.lang.toUpperCase()}
                        </p>
                      </div>
                      {downloadingId === track.id ? (
                        <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                      ) : (
                        <span className="text-[11px] font-mono text-amber-400 shrink-0 flex items-center gap-1">
                          <Check className="w-3.5 h-3.5" />
                          Load
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {results.map((item) => (
                <button
                  key={`${item.type}-${item.imdbId}`}
                  type="button"
                  onClick={() => fetchTracksForMedia(item)}
                  className="w-full p-2.5 rounded-xl bg-[#08090B] hover:bg-white/[0.05] border border-white/[0.07] flex items-center gap-3 text-left transition-colors cursor-pointer"
                >
                  {item.poster ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.poster}
                      alt=""
                      className="w-10 h-14 rounded-lg object-cover bg-zinc-900 shrink-0"
                    />
                  ) : (
                    <div className="w-10 h-14 rounded-lg bg-zinc-900 flex items-center justify-center shrink-0">
                      <Sparkles className="w-4 h-4 text-zinc-600" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white truncate">
                      {item.title}
                    </p>
                    <p className="text-[11px] font-mono text-zinc-500 mt-0.5">
                      {item.year || "N/A"} ·{" "}
                      <span className="uppercase">{item.type}</span>
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
