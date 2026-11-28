import { CoachingInsight, formatTime } from "@/lib/analysis";
import { Clock, Activity, Volume2, Eye, Pause, ThumbsUp, MessageCircleWarning, Mic, Play } from "lucide-react";

const ICONS: Record<CoachingInsight["icon"], typeof Clock> = {
  pacing: Clock,
  monotone: Activity,
  energy: Volume2,
  clarity: Eye,
  pause: Pause,
  positive: ThumbsUp,
  filler: MessageCircleWarning,
  mic: Mic,
};

const SEVERITY: Record<CoachingInsight["severity"], { label: string; cls: string }> = {
  high: { label: "Priority", cls: "bg-coral" },
  medium: { label: "Improve", cls: "bg-secondary" },
  low: { label: "Tip", cls: "bg-muted" },
  positive: { label: "Strength", cls: "bg-mint" },
};

export default function CoachingPanel({ insights, onSeek }: { insights: CoachingInsight[]; onSeek?: (t: number) => void }) {
  return (
    <section className="mb-8">
      <h2 className="font-display font-black text-xl">Coaching insights</h2>
      <p className="text-xs text-muted-foreground mt-1 mb-5">Ranked by impact, and tied to the exact moment in your speech.</p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {insights.map((ins) => {
          const Icon = ICONS[ins.icon] || Activity;
          const sev = SEVERITY[ins.severity];
          return (
            <article key={ins.id} className="brutal-card bg-card p-5 flex flex-col gap-3">
              <div className="flex items-start gap-3">
                <div className={`w-10 h-10 rounded-lg brutal-border flex items-center justify-center shrink-0 ${sev.cls}`}>
                  <Icon className="w-5 h-5" strokeWidth={2.5} />
                </div>
                <div className="min-w-0">
                  <span className={`inline-block text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full brutal-border mb-1 ${sev.cls}`}>
                    {sev.label}
                  </span>
                  <h3 className="font-display font-black text-base leading-tight">{ins.title}</h3>
                </div>
              </div>
              <p className="text-sm leading-relaxed text-muted-foreground">{ins.body}</p>
              <div className="bg-background brutal-border rounded-lg p-3 mt-auto">
                <p className="text-[10px] uppercase tracking-[0.15em] font-black mb-1">What to do</p>
                <p className="text-sm leading-relaxed">{ins.fix}</p>
              </div>
              {onSeek && ins.time !== undefined && (
                <button
                  onClick={() => onSeek(ins.time!)}
                  className="self-start inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider hover:text-primary"
                >
                  <Play className="w-3.5 h-3.5" fill="currentColor" /> Hear it at {formatTime(ins.time)}
                </button>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
