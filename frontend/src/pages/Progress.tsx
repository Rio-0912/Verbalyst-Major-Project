import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LineChart, Line, XAxis, YAxis, ResponsiveContainer, Tooltip, CartesianGrid } from "recharts";
import { Award, Loader2, TrendingUp, TrendingDown, Minus, Mic } from "lucide-react";
import DashboardLayout from "@/components/DashboardLayout";
import { useAnalyses, practiceStreak } from "@/hooks/use-analyses";
import { SCORE_LABELS, ScoreBreakdown } from "@/lib/analysis";
import { AnalysisSummary } from "@/lib/api";

type Key = keyof ScoreBreakdown;
const SERIES: { key: Key; color: string }[] = [
  { key: "overall", color: "hsl(220 26% 14%)" },
  { key: "pacing", color: "hsl(217 91% 55%)" },
  { key: "fluency", color: "hsl(351 85% 60%)" },
  { key: "expressiveness", color: "hsl(270 70% 55%)" },
  { key: "energy", color: "hsl(32 95% 50%)" },
  { key: "clarity", color: "hsl(160 59% 38%)" },
];

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function achievements(scored: AnalysisSummary[], all: AnalysisSummary[]) {
  const s = scored.map((a) => a.scores!);
  const m = scored.map((a) => a.metrics || {});
  const list: { title: string; desc: string; earned: boolean; cls: string }[] = [
    { title: "First Words", desc: "Complete your first analysis", earned: all.length >= 1, cls: "bg-mint" },
    { title: "Regular", desc: "Complete 5 sessions", earned: all.length >= 5, cls: "bg-secondary" },
    { title: "Dedicated", desc: "Complete 20 sessions", earned: all.length >= 20, cls: "bg-coral" },
    { title: "On a Roll", desc: "Practise 3 days in a row", earned: practiceStreak(all) >= 3, cls: "bg-primary text-primary-foreground" },
    { title: "Confident Speaker", desc: "Overall score of 80+", earned: s.some((x) => x.overall >= 80), cls: "bg-mint" },
    { title: "Filler Slayer", desc: "A 60s+ talk with zero fillers", earned: m.some((x) => x.filler_count === 0 && (x.total_duration ?? 0) >= 60), cls: "bg-secondary" },
    { title: "Captivating", desc: "Expressiveness of 85+", earned: s.some((x) => x.expressiveness >= 85), cls: "bg-coral" },
    { title: "Perfect Pace", desc: "Pacing of 95+", earned: s.some((x) => x.pacing >= 95), cls: "bg-primary text-primary-foreground" },
  ];
  return list;
}

const Progress = () => {
  const navigate = useNavigate();
  const { analyses, loading, error, backfilling } = useAnalyses();
  const [active, setActive] = useState<Set<Key>>(new Set(["overall"]));

  const scored = useMemo(
    () => analyses.filter((a) => a.scores).sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at)),
    [analyses],
  );
  const chart = scored.map((a, i) => ({
    i: i + 1,
    date: new Date(a.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    ...a.scores!,
    id: a._id,
  }));

  // Compare the first three sessions with the most recent three.
  const n = Math.min(3, Math.floor(scored.length / 2));
  const deltas = (Object.keys(SCORE_LABELS) as Key[]).filter((k) => k !== "overall").map((k) => {
    const first = avg(scored.slice(0, n).map((a) => a.scores![k] ?? 0));
    const last = avg(scored.slice(-n).map((a) => a.scores![k] ?? 0));
    return { k, change: Math.round(last - first), last: Math.round(last) };
  });
  const fillerTrend = (() => {
    const f = (xs: AnalysisSummary[]) => avg(xs.map((a) => Number(a.metrics?.fillers_per_min ?? 0)));
    return n ? { first: f(scored.slice(0, n)), last: f(scored.slice(-n)) } : null;
  })();

  const toggle = (k: Key) =>
    setActive((prev) => {
      const next = new Set(prev);
      if (next.has(k) && next.size > 1) next.delete(k);
      else next.add(k);
      return next;
    });

  const badges = achievements(scored, analyses);

  return (
    <DashboardLayout>
      <div className="max-w-5xl pb-20 md:pb-0">
        <div className="flex items-end justify-between mb-8 gap-4">
          <h1 className="font-display text-4xl font-black">Your progress</h1>
          {backfilling > 0 && (
            <span className="text-xs font-bold text-muted-foreground flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Scoring {backfilling} older session{backfilling > 1 ? "s" : ""}…
            </span>
          )}
        </div>

        {loading && (
          <div className="brutal-card bg-card p-10 flex items-center justify-center gap-3">
            <Loader2 className="w-5 h-5 animate-spin" /> <span className="text-sm font-bold">Loading…</span>
          </div>
        )}
        {error && <div className="brutal-card bg-destructive/10 p-6 mb-6 text-sm font-bold text-destructive">{error}</div>}

        {!loading && !error && scored.length < 2 && (
          <div className="brutal-card bg-card p-10 text-center mb-10">
            <TrendingUp className="w-10 h-10 mx-auto mb-4 text-muted-foreground" />
            <p className="font-display text-lg font-black mb-2">
              {scored.length === 0 ? "No sessions yet" : "One session down. Record one more to see trends."}
            </p>
            <p className="text-sm text-muted-foreground mb-5">Progress charts appear once you have two or more analyses.</p>
            <button onClick={() => navigate("/record")} className="brutal-btn bg-primary text-primary-foreground text-sm rounded-lg inline-flex items-center gap-2">
              <Mic className="w-4 h-4" /> Record a session
            </button>
          </div>
        )}

        {scored.length >= 2 && (
          <>
            <div className="brutal-card bg-card p-6 mb-8">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                <h2 className="font-display text-xl font-black">Scores over time</h2>
                <div className="flex flex-wrap gap-2">
                  {SERIES.map((s) => (
                    <button
                      key={s.key}
                      onClick={() => toggle(s.key)}
                      aria-pressed={active.has(s.key)}
                      className={`text-[11px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full brutal-border flex items-center gap-1.5 ${active.has(s.key) ? "bg-foreground text-background" : "bg-background"}`}
                    >
                      <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
                      {SCORE_LABELS[s.key]}
                    </button>
                  ))}
                </div>
              </div>
              <ResponsiveContainer width="100%" height={280}>
                <LineChart
                  data={chart}
                  margin={{ left: -20, right: 8, top: 8 }}
                  className="cursor-pointer"
                  onClick={(st) => {
                    const id = (st?.activePayload?.[0]?.payload as { id?: string } | undefined)?.id;
                    if (id) navigate(`/report/${id}`);
                  }}
                >
                  <CartesianGrid stroke="hsl(var(--muted))" vertical={false} />
                  <XAxis dataKey="date" tickLine={false} axisLine={{ strokeWidth: 2 }} fontSize={11} fontWeight={600} />
                  <YAxis domain={[0, 100]} tickLine={false} axisLine={{ strokeWidth: 2 }} fontSize={11} />
                  <Tooltip
                    contentStyle={{ border: "2px solid hsl(var(--foreground))", borderRadius: 8, boxShadow: "var(--shadow-brutal-sm)", fontWeight: 600 }}
                    formatter={(v: number, k: string) => [v, SCORE_LABELS[k as Key] ?? k]}
                  />
                  {SERIES.filter((s) => active.has(s.key)).map((s) => (
                    <Line
                      key={s.key}
                      type="monotone"
                      dataKey={s.key}
                      stroke={s.color}
                      strokeWidth={s.key === "overall" ? 3 : 2}
                      dot={{ r: 4, strokeWidth: 2, fill: "hsl(var(--background))" }}
                      activeDot={{ r: 6 }}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>

            <h2 className="font-display text-xl font-black mb-1">What changed</h2>
            <p className="text-xs text-muted-foreground mb-4">Average of your first {n} vs. your latest {n} session{n > 1 ? "s" : ""}.</p>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-10">
              {deltas.map(({ k, change, last }) => {
                const Icon = change > 0 ? TrendingUp : change < 0 ? TrendingDown : Minus;
                return (
                  <div key={k} className="brutal-card bg-card p-4">
                    <p className="text-xs font-black uppercase tracking-wider">{SCORE_LABELS[k]}</p>
                    <p className={`font-display text-2xl font-black flex items-center gap-1 ${change > 0 ? "text-emerald-700" : change < 0 ? "text-red-700" : ""}`}>
                      <Icon className="w-5 h-5" strokeWidth={3} /> {change > 0 ? "+" : ""}{change}
                    </p>
                    <p className="text-[11px] text-muted-foreground font-semibold">now {last}</p>
                  </div>
                );
              })}
              {fillerTrend && (
                <div className="brutal-card bg-card p-4">
                  <p className="text-xs font-black uppercase tracking-wider">Fillers/min</p>
                  <p className={`font-display text-2xl font-black ${fillerTrend.last < fillerTrend.first ? "text-emerald-700" : fillerTrend.last > fillerTrend.first ? "text-red-700" : ""}`}>
                    {fillerTrend.first.toFixed(1)} → {fillerTrend.last.toFixed(1)}
                  </p>
                  <p className="text-[11px] text-muted-foreground font-semibold">lower is better</p>
                </div>
              )}
            </div>
          </>
        )}

        {!loading && !error && (
          <>
            <h2 className="font-display text-xl font-black mb-4">
              Achievements <span className="text-muted-foreground text-base">{badges.filter((b) => b.earned).length}/{badges.length}</span>
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {badges.map((b) => (
                <div key={b.title} className={`brutal-border rounded-lg p-4 ${b.earned ? `${b.cls} brutal-shadow-sm` : "bg-muted/50 opacity-60 border-dashed"}`}>
                  <Award className="w-5 h-5 mb-2" strokeWidth={2.5} />
                  <p className="font-display font-black text-sm">{b.title}</p>
                  <p className="text-[11px] font-semibold opacity-80">{b.desc}</p>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </DashboardLayout>
  );
};

export default Progress;
