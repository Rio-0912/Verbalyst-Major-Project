import { useCallback, useEffect, useState } from "react";
import { analyzeData, metricsForStorage } from "@/lib/analysis";
import { AnalysisSummary, deleteAnalysis, fetchAnalyses, fetchAnalysis, saveScores } from "@/lib/api";

/**
 * Loads the session list and backfills scores for sessions that were saved
 * before scores were persisted (or with an older scoring version), so the
 * Dashboard and Progress charts cover the user's whole history.
 */
export function useAnalyses() {
  const [analyses, setAnalyses] = useState<AnalysisSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [backfilling, setBackfilling] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await fetchAnalyses();
        if (cancelled) return;
        setAnalyses(list);
        setLoading(false);

        const stale = list.filter((a) => a.scoring_version !== 2).slice(0, 25);
        setBackfilling(stale.length);
        for (const a of stale) {
          if (cancelled) return;
          try {
            const doc = await fetchAnalysis(a._id);
            if (!doc.fused?.length) continue;
            const r = analyzeData(doc.fused, doc.speaker_profile);
            const metrics = metricsForStorage(r.metrics);
            await saveScores(a._id, r.scores, metrics);
            if (!cancelled)
              setAnalyses((prev) =>
                prev.map((p) => (p._id === a._id ? { ...p, scores: r.scores, metrics, scoring_version: 2 } : p)),
              );
          } catch {
            /* skip broken docs */
          } finally {
            if (!cancelled) setBackfilling((n) => Math.max(0, n - 1));
          }
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Failed to load analyses");
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const remove = useCallback(async (id: string) => {
    await deleteAnalysis(id);
    setAnalyses((prev) => prev.filter((a) => a._id !== id));
  }, []);

  return { analyses, loading, error, backfilling, remove };
}

export function dayKey(d: string | Date) {
  const x = new Date(d);
  return `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
}

/** Consecutive days (ending today or yesterday) with at least one session. */
export function practiceStreak(analyses: AnalysisSummary[]): number {
  const days = new Set(analyses.map((a) => dayKey(a.created_at)));
  const d = new Date();
  if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);
  let streak = 0;
  while (days.has(dayKey(d))) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}
