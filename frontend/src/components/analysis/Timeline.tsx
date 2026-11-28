import { useState } from "react";
import { AnalysisResult, FusedWord, formatTime } from "@/lib/analysis";

type ViewMode = "loudness" | "pitch";

interface TimelineProps {
  analysis: AnalysisResult;
  currentTime: number;
  onSeek?: (t: number) => void;
}

function loudnessColor(db: number) {
  if (db < -25) return "#bfdbfe";
  if (db < -15) return "#60a5fa";
  if (db < -6) return "#f59e0b";
  return "#ef4444";
}

function pitchColor(st: number | null) {
  if (st === null) return "#e5e7eb";
  if (st < -3) return "#6d28d9";
  if (st < -1) return "#a78bfa";
  if (st < 1) return "#cbd5e1";
  if (st < 3) return "#fbbf24";
  return "#f97316";
}

const LEGEND: Record<ViewMode, { color: string; label: string }[]> = {
  loudness: [
    { color: "#bfdbfe", label: "Very soft" },
    { color: "#60a5fa", label: "Soft" },
    { color: "#f59e0b", label: "Normal" },
    { color: "#ef4444", label: "Emphasis" },
  ],
  pitch: [
    { color: "#6d28d9", label: "Low" },
    { color: "#cbd5e1", label: "Baseline" },
    { color: "#f97316", label: "High" },
  ],
};

export default function Timeline({ analysis, currentTime, onSeek }: TimelineProps) {
  const [mode, setMode] = useState<ViewMode>("loudness");
  const [hover, setHover] = useState<number | null>(null);
  const { allWords, pauses, fillerIdx, wordLoudness, wordPitchSt, totalDuration } = analysis;
  const t0 = allWords[0]?.start ?? 0;
  const span = Math.max(totalDuration, 0.001);
  const pct = (t: number) => ((t - t0) / span) * 100;

  // Pitch contour (semitones around the speaker's own median).
  const W = 1000;
  const H = 110;
  const pts = allWords
    .map((w, i) => ({ x: (pct((w.start + w.end) / 2) / 100) * W, st: wordPitchSt[i] }))
    .filter((p): p is { x: number; st: number } => p.st !== null && Math.abs(p.st) < 14);
  const lim = Math.max(6, ...pts.map((p) => Math.abs(p.st)));
  const y = (st: number) => H / 2 - (st / lim) * (H / 2 - 8);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${y(p.st).toFixed(1)}`).join(" ");

  const hw: FusedWord | null = hover !== null ? allWords[hover] : null;
  const playing = currentTime >= t0 && currentTime <= t0 + span;

  return (
    <section className="brutal-card bg-card p-6 md:p-8 mb-8">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-5">
        <div>
          <h2 className="font-display font-black text-xl">Speech timeline</h2>
          <p className="text-xs text-muted-foreground mt-1">
            Each block is a word{onSeek ? ". Click one to play from there" : ""}. Grey gaps are pauses; red ticks are fillers.
          </p>
        </div>
        <div className="flex brutal-border rounded-lg overflow-hidden shrink-0" role="tablist">
          {(["loudness", "pitch"] as ViewMode[]).map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`px-4 py-2 text-xs font-black uppercase tracking-wider ${mode === m ? "bg-foreground text-background" : "hover:bg-muted"}`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-4 mb-3 flex-wrap text-[11px] font-semibold">
        {LEGEND[mode].map((l) => (
          <span key={l.label} className="flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-sm border border-foreground/40" style={{ background: l.color }} />
            {l.label}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-sm border border-foreground/40 bg-muted" /> Pause
        </span>
      </div>

      <div className="relative">
        <div className="relative w-full h-20 bg-muted/60 rounded-lg overflow-hidden brutal-border">
          {pauses.map((p, i) => (
            <div
              key={`p${i}`}
              className="absolute top-0 h-full flex items-center justify-center"
              style={{
                left: `${pct(p.start)}%`,
                width: `${(p.duration / span) * 100}%`,
                background: p.kind === "freeze" ? "rgba(239,68,68,0.15)" : "transparent",
              }}
              title={`${p.duration.toFixed(1)}s ${p.kind} pause`}
            >
              {p.duration >= 0.8 && <span className="text-[9px] font-mono text-muted-foreground">{p.duration.toFixed(1)}s</span>}
            </div>
          ))}
          {allWords.map((w, i) => (
            <button
              key={i}
              type="button"
              aria-label={`${w.word} at ${formatTime(w.start)}`}
              className="absolute top-2 bottom-2 rounded-[2px] hover:brightness-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-foreground"
              style={{
                left: `${pct(w.start)}%`,
                width: `max(2px, calc(${((w.end - w.start) / span) * 100}% - 1px))`,
                background: mode === "loudness" ? loudnessColor(wordLoudness[i]) : pitchColor(wordPitchSt[i]),
              }}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              onClick={() => onSeek?.(w.start)}
            >
              {fillerIdx.has(i) && <span className="absolute -top-2 left-1/2 -translate-x-1/2 w-1 h-2 bg-red-600" />}
            </button>
          ))}
          {playing && (
            <div className="absolute top-0 bottom-0 w-0.5 bg-foreground pointer-events-none" style={{ left: `${pct(currentTime)}%` }} />
          )}
        </div>

        {hw && hover !== null && (
          <div
            className="absolute z-20 top-full mt-2 -translate-x-1/2 pointer-events-none brutal-card bg-background px-3 py-2 text-xs min-w-[150px]"
            style={{ left: `clamp(80px, ${pct((hw.start + hw.end) / 2)}%, calc(100% - 80px))` }}
          >
            <p className="font-display font-black text-sm">"{hw.word}"</p>
            <p className="font-mono text-[10px] text-muted-foreground mb-1">{formatTime(hw.start)} · {((hw.end - hw.start) * 1000).toFixed(0)} ms</p>
            <p className="flex justify-between gap-3"><span className="text-muted-foreground">Volume</span><b>{wordLoudness[hover].toFixed(0)} dB</b></p>
            <p className="flex justify-between gap-3">
              <span className="text-muted-foreground">Pitch</span>
              <b>{wordPitchSt[hover] === null ? "unvoiced" : `${wordPitchSt[hover]! > 0 ? "+" : ""}${wordPitchSt[hover]!.toFixed(1)} st`}</b>
            </p>
            <p className="flex justify-between gap-3"><span className="text-muted-foreground">Clarity</span><b>{Math.round(hw.probability * 100)}%</b></p>
            {fillerIdx.has(hover) && <p className="text-red-700 font-bold mt-1">Filler word</p>}
          </div>
        )}
      </div>

      <div className="flex justify-between mt-1.5 text-[10px] font-mono text-muted-foreground">
        <span>{formatTime(t0)}</span>
        <span>{formatTime(t0 + span)}</span>
      </div>

      {pts.length > 2 && (
        <div className="mt-5">
          <p className="text-[11px] uppercase tracking-wider font-black mb-2">Intonation (semitones vs. your baseline)</p>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-24 brutal-border rounded-lg bg-background" preserveAspectRatio="none" aria-hidden>
            <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke="hsl(var(--muted-foreground))" strokeDasharray="6 5" strokeWidth={1} opacity={0.5} />
            <path d={line} fill="none" stroke="#7c3aed" strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            {playing && <line x1={(pct(currentTime) / 100) * W} x2={(pct(currentTime) / 100) * W} y1={0} y2={H} stroke="hsl(var(--foreground))" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
          </svg>
          <p className="text-[11px] text-muted-foreground mt-1.5">
            A flat line means monotone. Lively speakers swing 3–5 semitones around the dashed baseline.
          </p>
        </div>
      )}
    </section>
  );
}
