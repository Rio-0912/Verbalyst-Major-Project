import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2, Star, Check } from "lucide-react";
import { analyzeData, FusedSegment, SpeakerProfile, metricsForStorage, formatTime } from "@/lib/analysis";
import { fetchAnalyses, fetchAnalysis, loadAnalysisData, loadAnalysisMeta, saveFeedback, saveScores } from "@/lib/api";
import sampleData from "@/lib/sampleData.json";
import ScoreHeader from "@/components/analysis/ScoreHeader";
import Timeline from "@/components/analysis/Timeline";
import Transcript from "@/components/analysis/Transcript";
import CoachingPanel from "@/components/analysis/CoachingPanel";
import DashboardLayout from "@/components/DashboardLayout";

type Source = "live" | "sample" | "saved";

interface Loaded {
  source: Source;
  fused: FusedSegment[];
  profile: SpeakerProfile | null;
  id?: string;
  audioUrl?: string | null;
  filename?: string;
  language?: string;
  pipelineTime?: number;
  createdAt?: string;
  savedOverall?: number;
  scoringVersion?: number;
  rating?: number;
}

const SAMPLE = sampleData as { fused: FusedSegment[]; speaker_profile: SpeakerProfile };

function Stat({ value, label }: { value: string | number; label: string }) {
  return (
    <div className="brutal-border rounded-lg bg-background px-4 py-3">
      <p className="font-display text-2xl font-black tabular-nums leading-none">{value}</p>
      <p className="text-[10px] text-muted-foreground font-black uppercase tracking-wider mt-1.5">{label}</p>
    </div>
  );
}

function Feedback({ id, initial }: { id: string; initial?: number }) {
  const [rating, setRating] = useState(initial ?? 0);
  const [hover, setHover] = useState(0);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(initial ? "saved" : "idle");

  const submit = async (r: number) => {
    setRating(r);
    setState("saving");
    try {
      await saveFeedback(id, r);
      setState("saved");
    } catch {
      setState("error");
    }
  };

  return (
    <div className="brutal-card bg-secondary/30 p-5 mb-8 flex flex-col sm:flex-row sm:items-center gap-4 justify-between">
      <div>
        <p className="font-display font-black">How did this speech actually feel?</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          Your rating trains Verbalyst's scoring model to match real listener judgement.
        </p>
      </div>
      <div className="flex items-center gap-3">
        <div className="flex" onMouseLeave={() => setHover(0)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              aria-label={`Rate ${n} of 5`}
              onMouseEnter={() => setHover(n)}
              onClick={() => submit(n)}
              className="p-1"
              disabled={state === "saving"}
            >
              <Star
                className="w-7 h-7"
                strokeWidth={2.5}
                fill={(hover || rating) >= n ? "hsl(var(--secondary))" : "transparent"}
              />
            </button>
          ))}
        </div>
        {state === "saving" && <Loader2 className="w-4 h-4 animate-spin" />}
        {state === "saved" && <Check className="w-5 h-5 text-emerald-700" strokeWidth={3} />}
        {state === "error" && <span className="text-xs text-destructive font-bold">Couldn't save</span>}
      </div>
    </div>
  );
}

const Report = () => {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const audioRef = useRef<HTMLAudioElement>(null);
  const [currentTime, setCurrentTime] = useState(-1);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError("");
    (async () => {
      if (id) {
        // Fresh upload: use the hand-off from Record to skip a round trip.
        const meta = loadAnalysisMeta();
        const live = loadAnalysisData();
        if (meta?.analysis_id === id && live?.length) {
          if (!cancelled)
            setData({
              source: "live", fused: live, profile: meta.speaker_profile ?? null, id,
              audioUrl: meta.audio_url, filename: meta.filename, language: meta.language,
              pipelineTime: meta.total_pipeline_time,
            });
          return;
        }
        try {
          const doc = await fetchAnalysis(id);
          if (!cancelled)
            setData({
              source: "saved", fused: doc.fused, profile: doc.speaker_profile ?? null, id,
              audioUrl: doc.audio_url, filename: doc.filename, language: doc.language,
              pipelineTime: doc.total_pipeline_time, createdAt: doc.created_at,
              savedOverall: doc.scores?.overall, scoringVersion: doc.scoring_version, rating: doc.user_rating,
            });
        } catch (e) {
          if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't load this report");
        }
        return;
      }
      // /report with no id → open the most recent saved report, else the sample.
      try {
        const list = await fetchAnalyses();
        if (list.length && !cancelled) {
          navigate(`/report/${list[0]._id}`, { replace: true });
          return;
        }
      } catch {
        /* backend offline: fall through to sample */
      }
      if (!cancelled) setData({ source: "sample", fused: SAMPLE.fused, profile: SAMPLE.speaker_profile });
    })();
    return () => {
      cancelled = true;
    };
  }, [id, navigate]);

  const analysis = useMemo(() => (data?.fused.length ? analyzeData(data.fused, data.profile) : null), [data]);

  // Persist scores + feature vector so Dashboard/Progress can chart history.
  useEffect(() => {
    if (!analysis || !data?.id) return;
    if (data.scoringVersion === 2 && data.savedOverall === analysis.scores.overall) return;
    saveScores(data.id, analysis.scores, metricsForStorage(analysis.metrics)).catch(() => {});
  }, [analysis, data]);

  // Smooth playhead while audio plays.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    let raf = 0;
    const tick = () => {
      setCurrentTime(el.currentTime);
      if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => (raf = requestAnimationFrame(tick));
    const onStop = () => {
      cancelAnimationFrame(raf);
      setCurrentTime(el.currentTime);
    };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onStop);
    el.addEventListener("seeked", onStop);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onStop);
      el.removeEventListener("seeked", onStop);
    };
  }, [data?.audioUrl]);

  const seek = useCallback((t: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, t - 0.15);
    el.play().catch(() => {});
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);
  const onSeek = data?.audioUrl ? seek : undefined;

  if (error) {
    return (
      <DashboardLayout>
        <div className="brutal-card bg-destructive/10 p-8 max-w-md">
          <p className="font-display font-black text-lg mb-2">Report unavailable</p>
          <p className="text-sm text-muted-foreground mb-4">{error}</p>
          <button onClick={() => navigate("/dashboard")} className="brutal-btn bg-foreground text-background text-sm rounded-lg">
            Back to dashboard
          </button>
        </div>
      </DashboardLayout>
    );
  }

  if (data && !analysis) {
    return (
      <DashboardLayout>
        <div className="brutal-card bg-card p-8 max-w-md">
          <p className="font-display font-black text-lg mb-2">No speech found</p>
          <p className="text-sm text-muted-foreground mb-4">
            This recording didn't contain any clear speech to analyse. Try again closer to the microphone.
          </p>
          <button onClick={() => navigate("/record")} className="brutal-btn bg-foreground text-background text-sm rounded-lg">
            Record again
          </button>
        </div>
      </DashboardLayout>
    );
  }

  if (!data || !analysis) {
    return (
      <DashboardLayout>
        <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
          <Loader2 className="w-8 h-8 animate-spin" />
          <p className="text-muted-foreground text-sm font-bold uppercase tracking-wider">Loading analysis…</p>
        </div>
      </DashboardLayout>
    );
  }

  const m = analysis.metrics;
  const badge = {
    sample: ["SAMPLE DATA", "bg-secondary"],
    live: ["NEW ANALYSIS", "bg-mint"],
    saved: ["SAVED REPORT", "bg-primary text-primary-foreground"],
  }[data.source];

  return (
    <DashboardLayout>
      <div className="max-w-5xl pb-20 md:pb-0">
        <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
          <div className="min-w-0">
            <h1 className="font-display text-3xl md:text-4xl font-black">Speech report</h1>
            <div className="flex flex-wrap items-center gap-2 mt-2 text-[11px] font-mono">
              <span className={`px-2 py-0.5 rounded brutal-border font-bold ${badge[1]}`}>{badge[0]}</span>
              {data.filename && <span className="text-muted-foreground truncate max-w-[220px]">{data.filename}</span>}
              {data.createdAt && <span className="text-muted-foreground">{new Date(data.createdAt).toLocaleString()}</span>}
              {data.language && <span className="text-muted-foreground uppercase">{data.language}</span>}
              {!!data.pipelineTime && <span className="text-muted-foreground">{data.pipelineTime}s processing</span>}
              {m.pipelineVersion === 1 && (
                <span className="text-muted-foreground" title="Recorded before the v2 pipeline. Re-upload for frame-accurate analysis.">
                  legacy pipeline
                </span>
              )}
            </div>
          </div>
          <button onClick={() => navigate("/record")} className="brutal-btn bg-primary text-primary-foreground text-sm rounded-lg shrink-0">
            New analysis
          </button>
        </header>

        {data.source === "sample" && (
          <div className="brutal-card bg-secondary/40 p-5 mb-8 flex flex-col sm:flex-row items-center justify-between gap-3">
            <p className="text-sm font-semibold">This is a sample report. Record or upload audio to see your own.</p>
            <button onClick={() => navigate("/record")} className="brutal-btn bg-foreground text-background text-xs rounded-lg whitespace-nowrap">
              Analyze your speech →
            </button>
          </div>
        )}

        {data.audioUrl && (
          <div className="brutal-card bg-card p-4 mb-8 sticky top-2 z-30">
            <audio ref={audioRef} controls src={data.audioUrl} className="w-full h-10" preload="metadata">
              Your browser does not support the audio element.
            </audio>
            <p className="text-[11px] text-muted-foreground mt-1.5">
              Tip: click any word in the timeline or transcript to hear it.
              {currentTime >= 0 && <span className="font-mono ml-2">{formatTime(currentTime)}</span>}
            </p>
          </div>
        )}

        <ScoreHeader analysis={analysis} />

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-8">
          <Stat value={m.wpm} label="Words / min" />
          <Stat value={`${m.totalDuration.toFixed(0)}s`} label="Duration" />
          <Stat value={m.wordCount} label="Words" />
          <Stat value={m.fillerCount} label="Fillers" />
          <Stat value={`±${m.pitchStdSt.toFixed(1)}`} label="Pitch (st)" />
          <Stat value={m.pauseCount} label="Pauses" />
        </div>

        <CoachingPanel insights={analysis.insights} onSeek={onSeek} />
        <Timeline analysis={analysis} currentTime={currentTime} onSeek={onSeek} />
        <Transcript analysis={analysis} currentTime={currentTime} onSeek={onSeek} />

        {data.id && <Feedback key={data.id} id={data.id} initial={data.rating} />}

        <footer className="text-center py-8 border-t-2 border-foreground/10">
          <p className="text-[10px] font-mono text-muted-foreground uppercase tracking-[0.2em] mb-4">
            Whisper + pYIN prosody · Verbalyst pipeline v{m.pipelineVersion}
          </p>
          <button onClick={() => navigate("/record")} className="brutal-btn bg-card text-foreground text-sm rounded-lg">
            Analyze another speech
          </button>
        </footer>
      </div>
    </DashboardLayout>
  );
};

export default Report;
