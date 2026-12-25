export interface SubtitleCue {
  id: number;
  start: number; // seconds
  end: number; // seconds
  text: string;
  normalized: string; // lowercase alphanumeric for fast voice-sync matching
}

export function normalizeSpeechText(input: string): string {
  return input
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^}]+\}/g, " ")
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/\([^)]+\)/g, " ")
    .replace(/♪[^♪]*♪/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseTimestamp(ts: string): number {
  const cleaned = ts.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    const h = parseFloat(parts[0]) || 0;
    const m = parseFloat(parts[1]) || 0;
    const s = parseFloat(parts[2]) || 0;
    return h * 3600 + m * 60 + s;
  }
  if (parts.length === 2) {
    const m = parseFloat(parts[0]) || 0;
    const s = parseFloat(parts[1]) || 0;
    return m * 60 + s;
  }
  return parseFloat(cleaned) || 0;
}

export function parseSubtitles(raw: string): SubtitleCue[] {
  const cleanRaw = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  // Detect ASS/SSA format
  if (cleanRaw.includes("[Events]") && cleanRaw.includes("Dialogue:")) {
    return parseAss(cleanRaw);
  }

  // SRT / WebVTT parser
  const blocks = cleanRaw.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  let idx = 1;

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    if (lines[0].startsWith("WEBVTT") || lines[0].startsWith("NOTE")) continue;

    const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeLineIdx === -1) continue;

    const timeLine = lines[timeLineIdx];
    const [startRaw, endAndSettings] = timeLine.split("-->");
    if (!startRaw || !endAndSettings) continue;

    const endRaw = endAndSettings.trim().split(/\s+/)[0];
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      continue;
    }

    const textLines = lines
      .slice(timeLineIdx + 1)
      .map((l) =>
        l
          .replace(/<[^>]+>/g, "")
          .replace(/\{\\[^}]+\}/g, "")
          .trim()
      )
      .filter(Boolean);

    const text = textLines.join("\n").trim();
    if (!text) continue;

    cues.push({
      id: idx++,
      start,
      end,
      text,
      normalized: normalizeSpeechText(text),
    });
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function parseAss(raw: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = raw.split("\n");
  let idx = 1;

  for (const line of lines) {
    if (!line.startsWith("Dialogue:")) continue;
    const payload = line.slice("Dialogue:".length);
    const parts = payload.split(",");
    if (parts.length < 10) continue;

    const start = parseTimestamp(parts[1]);
    const end = parseTimestamp(parts[2]);
    const rawText = parts.slice(9).join(",");
    const text = rawText
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\N/g, "\n")
      .replace(/\\n/g, "\n")
      .trim();

    if (!text || end <= start) continue;
    cues.push({
      id: idx++,
      start,
      end,
      text,
      normalized: normalizeSpeechText(text),
    });
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}

export interface SubtitleMatchResult {
  cue: SubtitleCue;
  cueIndex: number;
  confidence: number; // 0..1
  matchedWords: number;
  estimatedTime: number; // seconds into the movie
}

/**
 * Matches a short spoken transcript snippet (from the in-browser tiny voice model)
 * against the loaded subtitle cues using multi-cue sliding window token similarity
 * + bigram overlap. Fast enough to scan 2,000 cues in < 3ms.
 */
export function matchTranscriptToSubtitles(
  transcript: string,
  cues: SubtitleCue[],
  options?: {
    hintTime?: number; // current estimated time in seconds
    searchRadiusSeconds?: number; // prioritize local window first
    snippetDurationSeconds?: number;
  }
): SubtitleMatchResult | null {
  const normTranscript = normalizeSpeechText(transcript);
  const words = normTranscript.split(" ").filter((w) => w.length >= 2);
  if (words.length < 2 || cues.length === 0) return null;

  const transcriptWordSet = new Set(words);
  const transcriptBigrams = new Set<string>();
  for (let i = 0; i < words.length - 1; i++) {
    transcriptBigrams.add(`${words[i]} ${words[i + 1]}`);
  }

  let bestScore = 0;
  let bestIdx = -1;
  let bestMatchedWords = 0;
  let bestEstimatedTime = 0;

  const hintTime = options?.hintTime;
  const radius = options?.searchRadiusSeconds ?? 90;
  const snippetDuration = options?.snippetDurationSeconds ?? 4.2;

  for (let i = 0; i < cues.length; i++) {
    // Combine up to 3 consecutive cues spanning ~8 seconds for snippet continuity
    const baseCue = cues[i];
    if (!baseCue.normalized) continue;

    let combined = baseCue.normalized;
    let windowEnd = baseCue.end;

    for (let j = i + 1; j < Math.min(cues.length, i + 4); j++) {
      if (cues[j].start - baseCue.start > 9) break;
      if (cues[j].normalized) {
        combined += " " + cues[j].normalized;
        windowEnd = cues[j].end;
      }
    }

    const cueWords = combined.split(" ").filter((w) => w.length >= 2);
    if (cueWords.length === 0) continue;

    const cueWordSet = new Set(cueWords);
    let overlap = 0;
    for (const w of transcriptWordSet) {
      if (cueWordSet.has(w)) {
        // Weight distinctive longer words higher than stop words
        overlap += w.length >= 5 ? 1.45 : w.length >= 3 ? 1.0 : 0.45;
      }
    }

    if (overlap < 1.5) continue;

    let bigramOverlap = 0;
    if (transcriptBigrams.size > 0) {
      for (let k = 0; k < cueWords.length - 1; k++) {
        if (transcriptBigrams.has(`${cueWords[k]} ${cueWords[k + 1]}`)) {
          bigramOverlap += 1;
        }
      }
    }

    const maxPossible = Array.from(transcriptWordSet).reduce(
      (acc, w) => acc + (w.length >= 5 ? 1.45 : w.length >= 3 ? 1.0 : 0.45),
      0
    );

    const recall = overlap / Math.max(1, maxPossible);
    const precision = overlap / Math.max(1, cueWordSet.size * 0.9);
    const bigramBoost =
      transcriptBigrams.size > 0
        ? (bigramOverlap / transcriptBigrams.size) * 0.35
        : 0;

    let score = recall * 0.62 + Math.min(1, precision) * 0.25 + bigramBoost;

    // Gentle proximity bonus if we already have a rough clock lock
    if (hintTime !== undefined && hintTime > 0) {
      const dist = Math.abs(baseCue.start - hintTime);
      if (dist <= radius) {
        score += 0.08 * (1 - dist / radius);
      }
    }

    // Clamp to [0, 1]
    score = Math.min(0.99, score);

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
      bestMatchedWords = Math.round(overlap);
      // Estimate playback position at the end of the captured audio snippet
      bestEstimatedTime = Math.min(
        windowEnd + 0.4,
        baseCue.start + Math.min(snippetDuration * 0.85, Math.max(1.5, windowEnd - baseCue.start))
      );
    }
  }

  if (bestIdx === -1 || bestScore < 0.34) {
    return null;
  }

  return {
    cue: cues[bestIdx],
    cueIndex: bestIdx,
    confidence: bestScore,
    matchedWords: bestMatchedWords,
    estimatedTime: bestEstimatedTime,
  };
}

export function findActiveCue(
  cues: SubtitleCue[],
  timeSeconds: number
): SubtitleCue | null {
  if (cues.length === 0 || timeSeconds < 0) return null;
  // Binary search for O(log n) lookup at 60fps
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= timeSeconds) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  // Check candidate and immediate neighbors (overlapping cues)
  for (let i = Math.max(0, candidate - 1); i <= Math.min(cues.length - 1, candidate + 1); i++) {
    if (timeSeconds >= cues[i].start && timeSeconds <= cues[i].end) {
      return cues[i];
    }
  }
  return null;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
