import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Mic, Flame, Trophy, Timer, ArrowRight, Loader2, Trash2, TrendingUp } from "lucide-react";
import DashboardLayout from "@/components/DashboardLayout";
import { useAnalyses, practiceStreak } from "@/hooks/use-analyses";
import { scoreTone } from "@/components/analysis/ScoreHeader";
import { AnalysisSummary } from "@/lib/api";

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function StatCard({ icon: Icon, label, value, sub, cls }: { icon: typeof Mic; label: string; value: string | number; sub?: string; cls: string }) {
  return (
    <div className={`brutal-card p-5 ${cls}`}>
      <Icon className="w-6 h-6 mb-3" strokeWidth={2.5} />
      <p className="text-xs font-black uppercase tracking-wider">{label}</p>
      <p className="font-display text-3xl font-black tabular-nums">{value}</p>
      {sub && <p className="text-xs font-semibold opacity-70 mt-0.5">{sub}</p>}
    </div>
  );
}

function Row({ a, onOpen, onDelete }: { a: AnalysisSummary; onOpen: () => void; onDelete: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const s = a.scores?.overall;
  const tone = s !== undefined ? scoreTone(s) : null;
  const wpm = a.metrics?.wpm;
  const fillers = a.metrics?.filler_count;

  return (
    <div className="brutal-card bg-card p-4 flex items-center gap-4">
      <button onClick={onOpen} className="flex items-center gap-4 min-w-0 flex-1 text-left group">
        <div className={`w-14 h-14 rounded-lg brutal-border flex items-center justify-center shrink-0 font-display font-black text-xl tabular-nums ${tone ? tone.bar : "bg-muted"}`}>
          {s ?? "–"}
        </div>
        <div className="min-w-0">
          <p className="font-bold text-sm truncate group-hover:underline underline-offset-4">{a.filename || "Untitled"}</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-0.5 text-xs text-muted-foreground">
            <span>{formatDate(a.created_at)}</span>
            {wpm != null && <span className="font-mono">{wpm} wpm</span>}
            {fillers != null && <span className="font-mono">{fillers} fillers</span>}
            {a.language && <span className="font-mono uppercase">{a.language}</span>}
          </div>
        </div>
      </button>
      {confirm ? (
        <div className="flex items-center gap-2 shrink-0">
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onDelete();
              } catch {
                setBusy(false);
                setConfirm(false);
              }
            }}
            className="text-xs font-black px-3 py-1.5 rounded-md brutal-border bg-destructive text-destructive-foreground"
          >
            {busy ? "Deleting…" : "Delete"}
          </button>
          <button onClick={() => setConfirm(false)} className="text-xs font-bold px-2 py-1.5">Cancel</button>
        </div>
      ) : (
        <div className="flex items-center gap-1 shrink-0">
          <button onClick={() => setConfirm(true)} aria-label="Delete analysis" className="p-2 rounded-md hover:bg-muted text-muted-foreground hover:text-destructive">
            <Trash2 className="w-4 h-4" />
          </button>
          <button onClick={onOpen} aria-label="Open report" className="p-2 rounded-md hover:bg-muted">
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}

const Dashboard = () => {
  const navigate = useNavigate();
  const { analyses, loading, error, backfilling, remove } = useAnalyses();

  const scored = analyses.filter((a) => a.scores);
  const recent = scored.slice(0, 5);
  const avgRecent = recent.length ? Math.round(recent.reduce((s, a) => s + a.scores!.overall, 0) / recent.length) : null;
  const best = scored.length ? Math.max(...scored.map((a) => a.scores!.overall)) : null;
  const streak = practiceStreak(analyses);
  const minutes = analyses.reduce((s, a) => s + ((a.metrics?.total_duration as number) || a.audio_duration || 0), 0) / 60;
  const latest = scored[0]?.scores;
  const prev = scored[1]?.scores;
  const delta = latest && prev ? latest.overall - prev.overall : null;

  return (
    <DashboardLayout>
      <div className="max-w-5xl pb-20 md:pb-0">
        <div className="brutal-card bg-primary text-primary-foreground p-8 md:p-10 mb-8 flex flex-col md:flex-row md:items-end justify-between gap-6">
          <div>
            <p className="font-display text-sm font-semibold uppercase tracking-wider mb-2 opacity-80">Your speech lab</p>
            <h1 className="font-display text-4xl md:text-5xl font-black mb-2">
              {latest ? `Last score: ${latest.overall}` : "Ready when you are."}
            </h1>
            <p className="text-primary-foreground/80 font-semibold">
              {delta === null
                ? "Record a speech to get your first report."
                : delta > 0
                  ? `Up ${delta} points from your previous session. Keep going!`
                  : delta < 0
                    ? `${Math.abs(delta)} points below last time. Check the coaching tips.`
                    : "Same as last time. Consistency is a skill too."}
            </p>
          </div>
          <button onClick={() => navigate("/record")} className="brutal-btn bg-secondary text-secondary-foreground rounded-lg inline-flex items-center gap-2 self-start md:self-auto">
            <Mic className="w-5 h-5" strokeWidth={2.5} /> New recording
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-10">
          <StatCard icon={TrendingUp} label="Avg (last 5)" value={avgRecent ?? "–"} sub={`${analyses.length} sessions total`} cls="bg-mint" />
          <StatCard icon={Trophy} label="Best score" value={best ?? "–"} cls="bg-secondary" />
          <StatCard icon={Flame} label="Streak" value={`${streak} day${streak === 1 ? "" : "s"}`} sub={streak ? "Practice again tomorrow" : "Practice today to start one"} cls="bg-coral" />
          <StatCard icon={Timer} label="Time practised" value={`${minutes.toFixed(minutes < 10 ? 1 : 0)}m`} cls="bg-card" />
        </div>

        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-2xl font-black">Sessions</h2>
          {backfilling > 0 && (
            <span className="text-xs font-bold text-muted-foreground flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Scoring {backfilling} older session{backfilling > 1 ? "s" : ""}…
            </span>
          )}
        </div>

        {loading && (
          <div className="brutal-card bg-card p-10 flex items-center justify-center gap-3">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-sm font-bold text-muted-foreground">Loading sessions…</span>
          </div>
        )}

        {error && (
          <div className="brutal-card bg-destructive/10 p-6 mb-4">
            <p className="text-sm text-destructive font-bold">{error}</p>
            <p className="text-xs text-muted-foreground mt-1">Start the backend (see backend/README.md) and refresh.</p>
          </div>
        )}

        {!loading && !error && analyses.length === 0 && (
          <div className="brutal-card bg-card p-10 text-center">
            <Mic className="w-10 h-10 mx-auto mb-4 text-muted-foreground" />
            <p className="font-display text-lg font-black mb-2">No sessions yet</p>
            <p className="text-sm text-muted-foreground mb-5">Record 30 seconds of speech to get your first report.</p>
            <div className="flex justify-center gap-3">
              <button onClick={() => navigate("/record")} className="brutal-btn bg-primary text-primary-foreground text-sm rounded-lg">Start recording</button>
              <button onClick={() => navigate("/report")} className="brutal-btn bg-card text-sm rounded-lg">See a sample report</button>
            </div>
          </div>
        )}

        <div className="space-y-3">
          {analyses.map((a) => (
            <Row key={a._id} a={a} onOpen={() => navigate(`/report/${a._id}`)} onDelete={() => remove(a._id)} />
          ))}
        </div>
      </div>
    </DashboardLayout>
  );
};

export default Dashboard;
