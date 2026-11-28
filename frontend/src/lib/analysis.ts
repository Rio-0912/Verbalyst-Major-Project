/**
 * Verbalyst scoring engine (v2).
 *
 * This file is the single source of truth for scores. It works on both
 * pipeline v1 data (coarse 0.5 s windows) and v2 data (frame-accurate
 * loudness_db / pitch_st per word) by deriving the same speaker-relative
 * quantities from whichever fields are present.
 *
 * Every measurement is relative to the speaker (semitones around their own
 * median pitch, dB below their own loud speech), so scores do not depend on
 * microphone gain or on whether the voice is naturally high or low.
 */

export interface WordAcoustics {
  rms_energy: number;
  mean_pitch_hz: number;
  pitch_variance: number;
  is_pause: boolean;
  // pipeline v2
  loudness_db?: number;
  pitch_st?: number | null;
  voiced_ratio?: number;
  pitch_std_st?: number;
  pitch_range_st?: number;
}

export interface FusedWord {
  word: string;
  start: number;
  end: number;
  probability: number;
  acoustics: WordAcoustics;
  raw_start?: number;
  raw_end?: number;
}

export interface FusedSegment {
  start: number;
  end: number;
  text: string;
  acoustic_summary: WordAcoustics;
  words: FusedWord[];
}

export interface SpeakerProfile {
  median_pitch_hz: number;
  pitch_std_st: number;
  pitch_range_st: number;
  loudness_std_db: number;
  snr_db: number;
  voiced_ratio: number;
}

export interface ScoreBreakdown {
  energy: number;
  pacing: number;
  expressiveness: number;
  fluency: number;
  clarity: number;
  overall: number;
}

export type ScoreKey = Exclude<keyof ScoreBreakdown, "overall">;

export const SCORE_WEIGHTS: Record<ScoreKey, number> = {
  pacing: 0.22,
  fluency: 0.22,
  expressiveness: 0.2,
  energy: 0.2,
  clarity: 0.16,
};

export const SCORE_LABELS: Record<keyof ScoreBreakdown, string> = {
  overall: "Overall",
  pacing: "Pacing",
  fluency: "Fluency",
  expressiveness: "Expressiveness",
  energy: "Projection",
  clarity: "Clarity",
};

export type PauseKind = "boundary" | "hesitation" | "freeze";

export interface Pause {
  start: number;
  end: number;
  duration: number;
  kind: PauseKind;
  afterWord: string;
  afterIndex: number;
}

export interface WordFlag {
  index: number;
  word: string;
  start: number;
}

export interface SpeechMetrics {
  totalDuration: number;
  speakingTime: number;
  wordCount: number;
  wpm: number;
  articulationRate: number;
  wpmVariability: number;
  medianPitchHz: number;
  pitchStdSt: number;
  pitchRangeSt: number;
  loudnessStdDb: number;
  softWordRatio: number;
  trailOffCount: number;
  trailOffRatio: number;
  fillerCount: number;
  fillersPerMin: number;
  topFillers: { word: string; count: number }[];
  repetitionCount: number;
  pauseCount: number;
  boundaryPauseCount: number;
  hesitationPauseCount: number;
  freezeCount: number;
  pauseRatio: number;
  avgConfidence: number;
  lowConfidenceCount: number;
  snrDb: number | null;
  pipelineVersion: number;
}

export interface CoachingInsight {
  id: string;
  icon: "pacing" | "monotone" | "energy" | "pause" | "positive" | "filler" | "clarity" | "mic";
  severity: "high" | "medium" | "low" | "positive";
  title: string;
  body: string;
  fix: string;
  time?: number;
}

export interface AnalysisResult {
  scores: ScoreBreakdown;
  verdict: string;
  scoreDescriptions: Record<ScoreKey, string>;
  insights: CoachingInsight[];
  metrics: SpeechMetrics;
  allWords: FusedWord[];
  segments: FusedSegment[];
  pauses: Pause[];
  fillerIdx: Set<number>;
  repetitionIdx: Set<number>;
  lowConfidenceIdx: Set<number>;
  wordLoudness: number[];
  wordPitchSt: (number | null)[];
  totalDuration: number;
  avgPitch: number;
  avgEnergy: number;
  wpm: number;
  segmentWPMs: { segment: FusedSegment; wpm: number }[];
}

// ---------------------------------------------------------------- helpers

export function clamp(val: number, min: number, max: number) {
  return Math.max(min, Math.min(max, val));
}

/** Piecewise-linear map through (x, y) knots, clamped at both ends. */
function piecewise(x: number, knots: [number, number][]): number {
  if (x <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [x0, y0] = knots[i - 1];
    const [x1, y1] = knots[i];
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return knots[knots.length - 1][1];
}

const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const std = (a: number[]) => {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(mean(a.map((v) => (v - m) ** 2)));
};
const median = (a: number[]) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const percentile = (a: number[], p: number) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
};

export function formatTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

const normalize = (w: string) => w.toLowerCase().replace(/[^a-z']/g, "");

// Hesitation sounds are always fillers; "like"/"you know" only when used as
// discourse markers (Whisper puts commas around them when primed for fillers).
const HESITATIONS = new Set([
  "um", "umm", "ummm", "uh", "uhh", "uhm", "er", "erm", "ah", "ahh", "hmm", "hm", "mm", "mmm", "mhm",
]);
const SOFT_DB = -25;
const LOW_CONFIDENCE = 0.5;

export function detectFillers(words: FusedWord[]): Set<number> {
  const out = new Set<number>();
  words.forEach((w, i) => {
    const n = normalize(w.word);
    const prev = i > 0 ? words[i - 1].word : "";
    if (HESITATIONS.has(n)) out.add(i);
    else if (n === "like" && (/,$/.test(w.word) || /,$/.test(prev))) out.add(i);
    else if (n === "know" && i > 0 && normalize(prev) === "you" && /,$/.test(w.word)) {
      out.add(i - 1);
      out.add(i);
    }
  });
  return out;
}

function detectRepetitions(words: FusedWord[], fillers: Set<number>): Set<number> {
  const out = new Set<number>();
  for (let i = 1; i < words.length; i++) {
    if (fillers.has(i) || fillers.has(i - 1)) continue;
    const a = normalize(words[i - 1].word);
    const b = normalize(words[i].word);
    if (a && a === b && words[i].start - words[i - 1].end < 1.0) out.add(i);
  }
  return out;
}

// ---------------------------------------------------------------- core

export function analyzeData(segments: FusedSegment[], profile?: SpeakerProfile | null): AnalysisResult {
  const allWords: FusedWord[] = segments.flatMap((s) => s.words);
  const isV2 = allWords.some((w) => typeof w.acoustics.loudness_db === "number");

  const firstStart = allWords.length ? allWords[0].start : 0;
  const lastEnd = allWords.length ? Math.max(...allWords.map((w) => w.end)) : 0;
  const totalDuration = Math.max(0, lastEnd - firstStart);

  // Speaker-relative loudness per word (dB below the speaker's loud speech).
  const rmsAll = allWords.map((w) => w.acoustics.rms_energy).filter((e) => e > 0);
  const rmsRef = percentile(rmsAll, 95) || 1;
  const wordLoudness = allWords.map((w) =>
    typeof w.acoustics.loudness_db === "number"
      ? w.acoustics.loudness_db
      : 20 * Math.log10(Math.max(w.acoustics.rms_energy, 1e-6) / rmsRef),
  );

  // Speaker-relative pitch per word (semitones around the speaker's median).
  const pitchesHz = allWords.map((w) => w.acoustics.mean_pitch_hz).filter((p) => p > 0);
  const medianPitchHz = profile?.median_pitch_hz || median(pitchesHz);
  const wordPitchSt = allWords.map((w) => {
    if (w.acoustics.pitch_st !== undefined) return w.acoustics.pitch_st;
    const p = w.acoustics.mean_pitch_hz;
    return p > 0 && medianPitchHz > 0 ? 12 * Math.log2(p / medianPitchHz) : null;
  });
  const stValues = wordPitchSt.filter((v): v is number => v !== null && Math.abs(v) < 18);
  const pitchStdSt = profile?.pitch_std_st ?? std(stValues);
  const pitchRangeSt = profile?.pitch_range_st ?? percentile(stValues, 90) - percentile(stValues, 10);

  const avgEnergy = mean(rmsAll);
  const avgPitch = mean(pitchesHz);

  // -------- pauses (gaps between consecutive words)
  const pauses: Pause[] = [];
  for (let i = 1; i < allWords.length; i++) {
    const prev = allWords[i - 1];
    const gap = allWords[i].start - prev.end;
    if (gap < 0.25) continue;
    const atBoundary = /[.,!?;:]$/.test(prev.word);
    const kind: PauseKind = gap > 3 ? "freeze" : atBoundary ? "boundary" : gap >= 0.6 ? "hesitation" : "boundary";
    pauses.push({ start: prev.end, end: allWords[i].start, duration: gap, kind, afterWord: prev.word, afterIndex: i - 1 });
  }
  const pauseTime = pauses.reduce((s, p) => s + p.duration, 0);
  const speakingTime = Math.max(0.001, totalDuration - pauseTime);

  // -------- rate
  const wordCount = allWords.length;
  const minutes = totalDuration / 60;
  const wpm = totalDuration > 0 ? Math.round(wordCount / minutes) : 0;
  const articulationRate = Math.round(wordCount / (speakingTime / 60));
  const segmentWPMs = segments.map((seg) => {
    const dur = seg.end - seg.start;
    return { segment: seg, wpm: dur > 0 ? Math.round((seg.words.length / dur) * 60) : 0 };
  });
  const segRates = segmentWPMs.filter((s) => s.segment.words.length >= 4).map((s) => s.wpm);
  const wpmVariability = mean(segRates) > 0 ? std(segRates) / mean(segRates) : 0;

  // -------- disfluency / clarity
  const fillerIdx = detectFillers(allWords);
  const repetitionIdx = detectRepetitions(allWords, fillerIdx);
  const fillerCounts = new Map<string, number>();
  fillerIdx.forEach((i) => {
    const n = normalize(allWords[i].word);
    fillerCounts.set(n, (fillerCounts.get(n) || 0) + 1);
  });
  const topFillers = [...fillerCounts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 4);
  const perMin = (n: number) => (minutes > 0 ? n / Math.max(minutes, 0.25) : 0);

  const contentIdx = allWords.map((_, i) => i).filter((i) => !fillerIdx.has(i));
  const avgConfidence = mean(contentIdx.map((i) => allWords[i].probability));
  const lowConfidenceIdx = new Set(contentIdx.filter((i) => allWords[i].probability < LOW_CONFIDENCE));

  // -------- projection
  const softWordRatio = wordCount ? wordLoudness.filter((d) => d < SOFT_DB).length / wordCount : 0;
  let trailOffCount = 0;
  let eligible = 0;
  let worstTrail: { seg: FusedSegment; drop: number } | null = null;
  let offset = 0;
  for (const seg of segments) {
    const n = seg.words.length;
    if (n >= 4) {
      eligible++;
      const loud = wordLoudness.slice(offset, offset + n);
      const drop = median(loud.slice(0, -2)) - mean(loud.slice(-2));
      if (drop > 6) {
        trailOffCount++;
        if (!worstTrail || drop > worstTrail.drop) worstTrail = { seg, drop };
      }
    }
    offset += n;
  }
  const trailOffRatio = eligible ? trailOffCount / eligible : 0;
  const loudnessStdDb = std(wordLoudness.filter((d) => d > -40));

  const freezeCount = pauses.filter((p) => p.kind === "freeze").length;
  const hesitationPauseCount = pauses.filter((p) => p.kind === "hesitation").length;
  const boundaryPauseCount = pauses.filter((p) => p.kind === "boundary").length;

  const metrics: SpeechMetrics = {
    totalDuration,
    speakingTime,
    wordCount,
    wpm,
    articulationRate,
    wpmVariability,
    medianPitchHz,
    pitchStdSt,
    pitchRangeSt,
    loudnessStdDb,
    softWordRatio,
    trailOffCount,
    trailOffRatio,
    fillerCount: fillerIdx.size,
    fillersPerMin: perMin(fillerIdx.size),
    topFillers,
    repetitionCount: repetitionIdx.size,
    pauseCount: pauses.length,
    boundaryPauseCount,
    hesitationPauseCount,
    freezeCount,
    pauseRatio: totalDuration > 0 ? pauseTime / totalDuration : 0,
    avgConfidence,
    lowConfidenceCount: lowConfidenceIdx.size,
    snrDb: profile?.snr_db ?? null,
    pipelineVersion: isV2 ? 2 : 1,
  };

  // -------- scores
  const pacing = clamp(
    piecewise(wpm, [[60, 10], [100, 70], [120, 100], [165, 100], [190, 65], [230, 15]]) -
      clamp((wpmVariability - 0.35) * 40, 0, 12) -
      Math.min(30, freezeCount * 10) -
      (pauses.length === 0 && totalDuration > 20 ? 10 : 0),
    0,
    100,
  );

  const expressiveness = clamp(
    0.75 * piecewise(pitchStdSt, [[1, 5], [1.8, 30], [2.5, 55], [3.5, 85], [4.5, 100]]) +
      0.25 * piecewise(loudnessStdDb, [[1.5, 20], [3, 70], [5, 100], [10, 100], [14, 70]]),
    0,
    100,
  );

  const energy = clamp(100 - trailOffRatio * 45 - piecewise(softWordRatio, [[0.05, 0], [0.15, 12], [0.35, 45]]), 0, 100);

  const fluency = clamp(
    100 -
      piecewise(metrics.fillersPerMin, [[0.5, 0], [2, 10], [5, 35], [10, 70]]) -
      Math.min(20, perMin(repetitionIdx.size) * 6) -
      Math.min(20, perMin(hesitationPauseCount) * 3),
    0,
    100,
  );

  const clarity = clamp(
    piecewise(avgConfidence, [[0.6, 20], [0.75, 50], [0.88, 85], [0.95, 100]]) -
      (wordCount ? (lowConfidenceIdx.size / wordCount) * 60 : 0),
    0,
    100,
  );

  const raw: Record<ScoreKey, number> = { pacing, fluency, expressiveness, energy, clarity };
  const overall = (Object.keys(SCORE_WEIGHTS) as ScoreKey[]).reduce(
    (s, k) => s + raw[k] * SCORE_WEIGHTS[k],
    0,
  );
  const scores: ScoreBreakdown = {
    pacing: Math.round(pacing),
    fluency: Math.round(fluency),
    expressiveness: Math.round(expressiveness),
    energy: Math.round(energy),
    clarity: Math.round(clarity),
    overall: Math.round(overall),
  };

  const result: AnalysisResult = {
    scores,
    verdict: generateVerdict(scores),
    scoreDescriptions: describeScores(scores, metrics),
    insights: [],
    metrics,
    allWords,
    segments,
    pauses,
    fillerIdx,
    repetitionIdx,
    lowConfidenceIdx,
    wordLoudness,
    wordPitchSt,
    totalDuration,
    avgPitch,
    avgEnergy,
    wpm,
    segmentWPMs,
  };
  result.insights = generateInsights(result, worstTrail);
  return result;
}

/** Flat numeric feature vector stored with each analysis (input for ml/train_scorer.py). */
export function metricsForStorage(m: SpeechMetrics): Record<string, number | null> {
  const r = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
  return {
    total_duration: r(m.totalDuration, 2),
    speaking_time: r(m.speakingTime, 2),
    word_count: m.wordCount,
    wpm: m.wpm,
    articulation_rate: m.articulationRate,
    wpm_variability: r(m.wpmVariability),
    median_pitch_hz: r(m.medianPitchHz, 1),
    pitch_std_st: r(m.pitchStdSt),
    pitch_range_st: r(m.pitchRangeSt),
    loudness_std_db: r(m.loudnessStdDb),
    soft_word_ratio: r(m.softWordRatio),
    trail_off_ratio: r(m.trailOffRatio),
    filler_count: m.fillerCount,
    fillers_per_min: r(m.fillersPerMin),
    repetition_count: m.repetitionCount,
    pause_count: m.pauseCount,
    hesitation_pause_count: m.hesitationPauseCount,
    freeze_count: m.freezeCount,
    pause_ratio: r(m.pauseRatio),
    avg_confidence: r(m.avgConfidence),
    low_confidence_count: m.lowConfidenceCount,
    snr_db: m.snrDb,
    pipeline_version: m.pipelineVersion,
  };
}

// ---------------------------------------------------------------- copy

function describeScores(s: ScoreBreakdown, m: SpeechMetrics): Record<ScoreKey, string> {
  const pacing =
    m.wpm > 165
      ? `${m.wpm} WPM is fast. Listeners need room to absorb each point.`
      : m.wpm < 110
        ? `${m.wpm} WPM is slow. It can read as hesitant.`
        : `${m.wpm} WPM sits in the clear, conversational range (120–165).`;

  const expressiveness =
    s.expressiveness >= 75
      ? `Pitch moves ${m.pitchStdSt.toFixed(1)} semitones around your baseline. Lively and engaging.`
      : s.expressiveness >= 45
        ? `${m.pitchStdSt.toFixed(1)} st of pitch movement. Some variety, with flat stretches.`
        : `Only ${m.pitchStdSt.toFixed(1)} st of pitch movement. Delivery sounds monotone.`;

  const energy =
    s.energy >= 80
      ? "Volume holds steady through the ends of sentences."
      : m.trailOffCount > 0
        ? `You trail off at the end of ${m.trailOffCount} sentence${m.trailOffCount > 1 ? "s" : ""}.`
        : `${Math.round(m.softWordRatio * 100)}% of words are spoken very softly.`;

  const fluency =
    m.fillerCount === 0 && m.repetitionCount === 0
      ? "No filler words or stumbles detected. Clean delivery."
      : `${m.fillerCount} filler${m.fillerCount === 1 ? "" : "s"} (${m.fillersPerMin.toFixed(1)}/min)` +
        (m.repetitionCount ? ` and ${m.repetitionCount} repeated word${m.repetitionCount > 1 ? "s" : ""}.` : ".");

  const clarity =
    s.clarity >= 80
      ? `Words recognised with ${Math.round(m.avgConfidence * 100)}% confidence. Crisp articulation.`
      : `${m.lowConfidenceCount} word${m.lowConfidenceCount === 1 ? " was" : "s were"} hard to recognise. Articulate word endings.`;

  return { pacing, expressiveness, energy, fluency, clarity };
}

function generateVerdict(s: ScoreBreakdown): string {
  const keys = Object.keys(SCORE_WEIGHTS) as ScoreKey[];
  const weakest = keys.reduce((a, b) => (s[a] <= s[b] ? a : b));
  const strongest = keys.reduce((a, b) => (s[a] >= s[b] ? a : b));
  const w = SCORE_LABELS[weakest].toLowerCase();
  const st = SCORE_LABELS[strongest].toLowerCase();
  if (s.overall >= 85) return `Excellent delivery. Your ${st} stands out; polish ${w} for a near-perfect talk.`;
  if (s.overall >= 70) return `Confident delivery with strong ${st}. ${SCORE_LABELS[weakest]} is your biggest lever.`;
  if (s.overall >= 55) return `Solid foundation. Focus on ${w} next; it's holding the overall score back.`;
  return `Plenty of room to grow. Start with ${w}, then build from your ${st}.`;
}

function generateInsights(
  a: AnalysisResult,
  worstTrail: { seg: FusedSegment; drop: number } | null,
): CoachingInsight[] {
  const { metrics: m, scores, segmentWPMs, allWords, pauses } = a;
  const out: CoachingInsight[] = [];
  const snippet = (t: string, n = 70) => (t.length > n ? `${t.slice(0, n)}…` : t);

  // Pacing
  const rated = segmentWPMs.filter((s) => s.segment.words.length >= 4);
  const fastest = rated.reduce<(typeof rated)[number] | null>((x, y) => (!x || y.wpm > x.wpm ? y : x), null);
  const slowest = rated.reduce<(typeof rated)[number] | null>((x, y) => (!x || y.wpm < x.wpm ? y : x), null);
  if (fastest && fastest.wpm > 180) {
    out.push({
      id: "pacing-fast", icon: "pacing", severity: fastest.wpm > 210 ? "high" : "medium",
      title: "You rush through parts of your speech",
      body: `At ${formatTime(fastest.segment.start)} you hit ~${fastest.wpm} WPM: "${snippet(fastest.segment.text)}"`,
      fix: "Slow down on complex ideas and pause after each new concept so it lands.",
      time: fastest.segment.start,
    });
  } else if (slowest && slowest.wpm < 95 && scores.pacing < 75) {
    out.push({
      id: "pacing-slow", icon: "pacing", severity: "medium",
      title: "Your pace drops in places",
      body: `Around ${formatTime(slowest.segment.start)} you slowed to ~${slowest.wpm} WPM, which can signal hesitation.`,
      fix: "Rehearse that passage until you can deliver it at 120+ WPM without rushing.",
      time: slowest.segment.start,
    });
  }

  // Fillers
  if (m.fillerCount > 0 && m.fillersPerMin >= 1.5) {
    const first = [...a.fillerIdx].sort((x, y) => x - y)[0];
    const list = m.topFillers.map((f) => `"${f.word}" ×${f.count}`).join(", ");
    out.push({
      id: "fillers", icon: "filler", severity: m.fillersPerMin > 5 ? "high" : "medium",
      title: `${m.fillerCount} filler words (${m.fillersPerMin.toFixed(1)} per minute)`,
      body: `Most frequent: ${list}. Strong speakers stay under 2 per minute.`,
      fix: "Replace the filler with a silent pause. Silence sounds confident; \"um\" sounds unsure.",
      time: allWords[first]?.start,
    });
  }

  // Monotone
  if (scores.expressiveness < 55) {
    const flattest = a.segments
      .filter((s) => s.words.length >= 4 && typeof s.acoustic_summary.pitch_std_st === "number")
      .sort((x, y) => (x.acoustic_summary.pitch_std_st ?? 0) - (y.acoustic_summary.pitch_std_st ?? 0))[0];
    out.push({
      id: "monotone", icon: "monotone", severity: scores.expressiveness < 35 ? "high" : "medium",
      title: "Your delivery sounds monotone",
      body:
        `Your pitch moves ±${m.pitchStdSt.toFixed(1)} semitones; engaging speakers typically reach 3–5.` +
        (flattest ? ` Flattest stretch: "${snippet(flattest.text, 50)}"` : ""),
      fix: "Pick 2–3 key words per sentence and lift your pitch on them. Let questions rise and conclusions fall.",
      time: flattest?.start,
    });
  }

  // Trail-off / projection
  if (worstTrail && m.trailOffRatio >= 0.25) {
    out.push({
      id: "trail-off", icon: "energy", severity: m.trailOffRatio > 0.5 ? "high" : "medium",
      title: "You trail off at the ends of sentences",
      body: `In ${m.trailOffCount} sentence${m.trailOffCount > 1 ? "s" : ""} your final words drop over 6 dB. Worst at ${formatTime(worstTrail.seg.start)}: "${snippet(worstTrail.seg.text, 50)}"`,
      fix: "Keep breath support through the last word. The end of a sentence usually carries the point.",
      time: worstTrail.seg.start,
    });
  } else if (m.softWordRatio > 0.15) {
    out.push({
      id: "soft", icon: "energy", severity: "medium",
      title: "Many words are barely audible",
      body: `${Math.round(m.softWordRatio * 100)}% of your words are 25 dB+ below your normal speaking volume.`,
      fix: "Speak from the diaphragm and aim your voice at the back of the room.",
    });
  }

  // Pauses
  const freezes = pauses.filter((p) => p.kind === "freeze");
  if (freezes.length > 0) {
    out.push({
      id: "freeze", icon: "pause", severity: "high",
      title: `${freezes.length} freeze moment${freezes.length > 1 ? "s" : ""} detected`,
      body: `Silence of ${freezes[0].duration.toFixed(1)}s after "${freezes[0].afterWord}" at ${formatTime(freezes[0].start)} sounds like a lost thread rather than a deliberate pause.`,
      fix: "If you blank, summarise your last point out loud. That buys time and keeps the audience with you.",
      time: freezes[0].start,
    });
  } else if (m.totalDuration > 20 && pauses.filter((p) => p.duration >= 0.6).length === 0) {
    out.push({
      id: "no-pauses", icon: "pause", severity: "medium",
      title: "You never pause for your audience",
      body: "There are no pauses longer than 0.6s. Listeners get no time to absorb what you said.",
      fix: "After each major point, hold a deliberate 1–2 second pause.",
    });
  } else if (m.hesitationPauseCount >= 3) {
    const h = pauses.find((p) => p.kind === "hesitation")!;
    out.push({
      id: "hesitation", icon: "pause", severity: "low",
      title: `${m.hesitationPauseCount} mid-sentence hesitations`,
      body: `Pauses that land mid-phrase (e.g. after "${h.afterWord}" at ${formatTime(h.start)}) break the flow, unlike pauses at the end of a sentence.`,
      fix: "Move pauses to punctuation: after a full idea, not in the middle of it.",
      time: h.start,
    });
  }

  // Clarity
  if (m.lowConfidenceCount >= 3 && scores.clarity < 75) {
    out.push({
      id: "clarity", icon: "clarity", severity: "medium",
      title: "Some words are unclear",
      body: `${m.lowConfidenceCount} words were hard for speech recognition to make out. That usually means mumbling or swallowed endings.`,
      fix: "Over-articulate consonants at the ends of words when you practise; it carries over naturally.",
    });
  }

  // Recording quality
  if (m.snrDb !== null && m.snrDb < 18) {
    out.push({
      id: "mic", icon: "mic", severity: "low",
      title: "Background noise may affect accuracy",
      body: `Your recording's signal-to-noise ratio is ~${Math.round(m.snrDb)} dB. Below ~20 dB, pitch and volume readings get less reliable.`,
      fix: "Record in a quieter room, closer to the mic.",
    });
  }

  // Strengths (always show what is working)
  const best = (Object.keys(SCORE_WEIGHTS) as ScoreKey[])
    .filter((k) => scores[k] >= 80)
    .sort((x, y) => scores[y] - scores[x])
    .slice(0, 2);
  for (const k of best) {
    out.push({
      id: `strength-${k}`, icon: "positive", severity: "positive",
      title: `Strength: ${SCORE_LABELS[k]}`,
      body: describeScores(scores, m)[k],
      fix: "Keep doing this. Record regularly so it stays consistent.",
    });
  }

  if (out.length === 0) {
    out.push({
      id: "positive", icon: "positive", severity: "positive",
      title: "Solid delivery overall",
      body: "Every dimension is in a healthy range.",
      fix: "Try a longer or more demanding talk to keep stretching.",
    });
  }

  const order = { high: 0, medium: 1, low: 2, positive: 3 };
  return out.sort((x, y) => order[x.severity] - order[y.severity]);
}

// ---------------------------------------------------------------- colours (timeline)

export function getEnergyColor(energy: number, avgEnergy: number): string {
  const ratio = avgEnergy > 0 ? energy / avgEnergy : 0.5;
  if (ratio < 0.4) return "#3b82f6";
  if (ratio < 0.7) return "#60a5fa";
  if (ratio < 1.0) return "#f59e0b";
  if (ratio < 1.5) return "#f97316";
  return "#ef4444";
}

export function getPitchColor(pitch: number, avgPitch: number): string {
  if (pitch <= 0) return "#6b7280";
  const ratio = avgPitch > 0 ? pitch / avgPitch : 1;
  if (ratio < 0.7) return "#7c3aed";
  if (ratio < 0.9) return "#a78bfa";
  if (ratio < 1.1) return "#c4b5fd";
  if (ratio < 1.3) return "#fbbf24";
  return "#facc15";
}

export function getEnergyLabel(energy: number, avgEnergy: number): string {
  if (avgEnergy <= 0) return "N/A";
  const ratio = energy / avgEnergy;
  if (ratio < 0.5) return "Low";
  if (ratio < 1.2) return "Medium";
  return "High";
}

export function getPitchLabel(pitch: number, avgPitch: number): string {
  if (pitch <= 0) return "Silent";
  if (avgPitch <= 0) return "N/A";
  const ratio = pitch / avgPitch;
  if (ratio < 0.85) return "Lower";
  if (ratio < 1.15) return "Average";
  return "Higher";
}
