import { AnalysisResult, SCORE_LABELS, SCORE_WEIGHTS, ScoreKey } from "@/lib/analysis";
import { Gauge, Waves, Activity, Volume2, Mic2 } from "lucide-react";

export function scoreTone(score: number) {
  if (score >= 75) return { text: "text-emerald-700", bar: "bg-mint", ring: "hsl(var(--mint))" };
  if (score >= 50) return { text: "text-amber-700", bar: "bg-secondary", ring: "hsl(var(--secondary))" };
  return { text: "text-red-700", bar: "bg-coral", ring: "hsl(var(--coral))" };
}

const ICONS: Record<ScoreKey, typeof Gauge> = {
  pacing: Gauge,
  fluency: Waves,
  expressiveness: Activity,
  energy: Volume2,
  clarity: Mic2,
};

function ScoreRing({ score, size = 168 }: { score: number; size?: number }) {
  const stroke = 14;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (score / 100) * circumference;
  const tone = scoreTone(score);

  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="hsl(var(--muted))" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={tone.ring}
          strokeWidth={stroke}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-[stroke-dashoffset] duration-1000 ease-out"
        />
        <circle cx={size / 2} cy={size / 2} r={radius + stroke / 2} fill="none" stroke="hsl(var(--foreground))" strokeWidth={2} />
        <circle cx={size / 2} cy={size / 2} r={radius - stroke / 2} fill="none" stroke="hsl(var(--foreground))" strokeWidth={2} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display font-black text-5xl leading-none tabular-nums">{score}</span>
        <span className="text-[10px] uppercase tracking-[0.2em] font-bold text-muted-foreground mt-1">/ 100</span>
      </div>
    </div>
  );
}

export default function ScoreHeader({ analysis }: { analysis: AnalysisResult }) {
  const { scores, verdict, scoreDescriptions, totalDuration } = analysis;
  const keys = Object.keys(SCORE_WEIGHTS) as ScoreKey[];

  return (
    <section className="mb-8">
      {totalDuration < 15 && (
        <div className="brutal-card bg-secondary/40 p-4 mb-6 text-sm font-semibold">
          Short speech ({totalDuration.toFixed(1)}s). Some metrics are less reliable. Aim for 30+ seconds.
        </div>
      )}

      <div className="brutal-card bg-card p-6 md:p-8">
        <div className="flex flex-col md:flex-row items-center gap-8 mb-8">
          <ScoreRing score={scores.overall} />
          <div className="text-center md:text-left">
            <p className="text-xs uppercase tracking-[0.2em] font-black text-muted-foreground mb-2">Delivery score</p>
            <p className="font-display text-xl md:text-2xl font-black leading-snug max-w-lg">{verdict}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
          {keys.map((k) => {
            const Icon = ICONS[k];
            const tone = scoreTone(scores[k]);
            return (
              <div key={k} className="brutal-border rounded-lg p-4 bg-background flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider font-black">
                    <Icon className="w-3.5 h-3.5" strokeWidth={2.5} />
                    {SCORE_LABELS[k]}
                  </span>
                  <span className={`font-display font-black text-xl tabular-nums ${tone.text}`}>{scores[k]}</span>
                </div>
                <div className="h-2.5 rounded-full brutal-border bg-muted overflow-hidden">
                  <div className={`h-full ${tone.bar} transition-[width] duration-700 ease-out`} style={{ width: `${scores[k]}%` }} />
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{scoreDescriptions[k]}</p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
