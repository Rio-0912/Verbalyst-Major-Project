import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Mic, Square, Upload, AlertCircle, Loader2, CheckCircle2, XCircle } from "lucide-react";
import DashboardLayout from "@/components/DashboardLayout";
import { fetchHealth, HealthStatus, processAudio, storeAnalysisData } from "@/lib/api";
import { formatTime } from "@/lib/analysis";

type State = "idle" | "recording" | "processing" | "error";

const MAX_RECORDING_S = 600;
const MIN_RECORDING_S = 3;
const STAGES = [
  { at: 0, label: "Uploading audio" },
  { at: 3, label: "Transcribing words with Whisper" },
  { at: 12, label: "Measuring pitch & loudness frame by frame" },
  { at: 25, label: "Fusing words with prosody" },
  { at: 40, label: "Almost there: long recordings take a little longer" },
];

function pickMimeType(): string | undefined {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported?.(t));
}

function extFor(mime: string) {
  if (mime.includes("mp4")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  return "webm";
}

const Record = () => {
  const navigate = useNavigate();
  const [state, setState] = useState<State>("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [fileName, setFileName] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState<number[]>(Array(24).fill(0));
  const [dragging, setDragging] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null | "offline">(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef(0);
  const timerRef = useRef<number>();
  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchHealth().then(setHealth).catch(() => setHealth("offline"));
    return () => {
      abortRef.current?.abort();
      cleanupStream();
      window.clearInterval(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function cleanupStream() {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
  }

  function startTimer() {
    const t0 = Date.now();
    setElapsed(0);
    window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => setElapsed((Date.now() - t0) / 1000), 250);
  }

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false },
      });
      streamRef.current = stream;

      // Live level meter
      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      const history: number[] = Array(24).fill(0);
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        const rms = Math.sqrt(sum / buf.length);
        history.push(Math.min(1, rms * 4));
        history.shift();
        setLevel([...history]);
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();

      const mimeType = pickMimeType();
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = rec;
      chunksRef.current = [];
      const startedAt = Date.now();
      rec.ondataavailable = (e) => e.data.size > 0 && chunksRef.current.push(e.data);
      rec.onstop = () => {
        window.clearInterval(timerRef.current);
        cleanupStream();
        const secs = (Date.now() - startedAt) / 1000;
        if (secs < MIN_RECORDING_S) {
          setErrorMsg(`That was only ${secs.toFixed(1)}s. Record at least ${MIN_RECORDING_S}s (30s+ gives the best feedback).`);
          setState("error");
          return;
        }
        const type = rec.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type });
        const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "-");
        upload(new File([blob], `Recording ${stamp}.${extFor(type)}`, { type }));
      };
      rec.start(1000);
      setState("recording");
      startTimer();
    } catch {
      cleanupStream();
      setErrorMsg("Microphone access was denied. Allow microphone permission in your browser and try again.");
      setState("error");
    }
  }

  function stopRecording() {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }

  useEffect(() => {
    if (state === "recording" && elapsed >= MAX_RECORDING_S) stopRecording();
  }, [elapsed, state]);

  async function upload(file: File) {
    if (!file.type.startsWith("audio/") && !/\.(mp3|wav|m4a|webm|ogg|flac|aac|opus)$/i.test(file.name)) {
      setErrorMsg("That doesn't look like an audio file. Try MP3, WAV, M4A or WebM.");
      setState("error");
      return;
    }
    setFileName(file.name);
    setErrorMsg("");
    setState("processing");
    startTimer();
    abortRef.current = new AbortController();
    try {
      const res = await processAudio(file, abortRef.current.signal);
      storeAnalysisData(res.fused, {
        analysis_id: res.analysis_id,
        filename: res.filename,
        audio_url: res.audio_url,
        language: res.language,
        processing_time: res.processing_time,
        total_pipeline_time: res.total_pipeline_time,
        speaker_profile: res.speaker_profile,
      });
      window.clearInterval(timerRef.current);
      navigate(`/report/${res.analysis_id}`);
    } catch (err) {
      window.clearInterval(timerRef.current);
      if ((err as Error).name === "AbortError") return;
      setErrorMsg(err instanceof Error ? err.message : "Something went wrong");
      setState("error");
    }
  }

  function reset() {
    setState("idle");
    setErrorMsg("");
    setFileName("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  const stage = [...STAGES].reverse().find((s) => elapsed >= s.at)!;
  const mlOk = health && health !== "offline" && health.ml_server.reachable;

  return (
    <DashboardLayout>
      <div
        className="flex flex-col items-center justify-center min-h-[75vh] text-center pb-20 md:pb-0"
        onDragOver={(e) => {
          if (state !== "idle") return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f && state === "idle") upload(f);
        }}
      >
        {health !== null && state === "idle" && (
          <div className="mb-8 inline-flex items-center gap-2 text-xs font-bold brutal-border rounded-full px-3 py-1.5 bg-card">
            {mlOk ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-700" /> Analysis engine online
                {health.ml_server.model && <span className="font-mono text-muted-foreground">· {health.ml_server.model} on {health.ml_server.device}</span>}
              </>
            ) : (
              <>
                <XCircle className="w-4 h-4 text-destructive" />
                {health === "offline" ? "Backend offline. Start it on port 8000." : "GPU analysis server unreachable. Check GPU_API_URL."}
              </>
            )}
          </div>
        )}

        {state === "idle" && (
          <>
            <h1 className="font-display text-4xl md:text-5xl font-black mb-3">Start recording</h1>
            <p className="text-muted-foreground mb-10 max-w-md">
              Speak naturally for 30 seconds or more: a pitch, an intro, a presentation. Or drop in an existing recording.
            </p>
          </>
        )}

        {state === "recording" && (
          <>
            <p className="font-mono text-5xl font-black tabular-nums mb-2">{formatTime(elapsed)}</p>
            <p className="text-sm font-black uppercase tracking-widest text-destructive mb-6 flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse" /> Recording
            </p>
            <div className="flex items-center gap-1 h-16 mb-8" aria-hidden>
              {level.map((v, i) => (
                <div key={i} className="w-2 rounded-full bg-foreground transition-[height] duration-75" style={{ height: `${8 + v * 56}px` }} />
              ))}
            </div>
            {elapsed > 5 && Math.max(...level) < 0.05 && (
              <p className="text-xs font-bold text-amber-700 mb-4">We can't hear you. Check that the right microphone is selected.</p>
            )}
          </>
        )}

        {state === "processing" && (
          <div className="flex flex-col items-center">
            <Loader2 className="w-12 h-12 animate-spin mb-6" strokeWidth={2.5} />
            <h1 className="font-display text-3xl md:text-4xl font-black mb-2">Analyzing your speech</h1>
            <p className="text-sm text-muted-foreground mb-6 max-w-sm truncate">{fileName}</p>
            <ol className="text-left space-y-2 mb-6">
              {STAGES.slice(0, 4).map((s, i) => {
                const current = Math.min(3, STAGES.indexOf(stage));
                const done = i < current;
                const active = i === current;
                return (
                  <li key={s.label} className={`flex items-center gap-2 text-sm font-semibold ${done || active ? "" : "opacity-40"}`}>
                    {done ? <CheckCircle2 className="w-4 h-4 text-emerald-700" /> : active ? <Loader2 className="w-4 h-4 animate-spin" /> : <span className="w-4 h-4 rounded-full border-2 border-foreground/40" />}
                    {s.label}
                  </li>
                );
              })}
            </ol>
            <p className="font-mono text-xs text-muted-foreground">{formatTime(elapsed)} elapsed{stage === STAGES[4] ? ` · ${stage.label}` : ""}</p>
            <button onClick={() => { abortRef.current?.abort(); reset(); }} className="mt-6 text-xs font-bold underline underline-offset-4">
              Cancel
            </button>
          </div>
        )}

        {state === "error" && (
          <div className="brutal-card bg-destructive/10 p-8 max-w-md mb-8">
            <AlertCircle className="w-10 h-10 text-destructive mx-auto mb-4" />
            <h2 className="font-display text-xl font-black mb-2">Analysis failed</h2>
            <p className="text-sm text-muted-foreground mb-5">{errorMsg}</p>
            <button onClick={reset} className="brutal-btn bg-foreground text-background px-6 py-2 text-sm rounded-lg">
              Try again
            </button>
          </div>
        )}

        {(state === "idle" || state === "recording") && (
          <div className="flex flex-col items-center gap-8">
            <button
              onClick={state === "idle" ? startRecording : stopRecording}
              aria-label={state === "idle" ? "Start recording" : "Stop recording"}
              className={`brutal-btn rounded-full w-32 h-32 flex items-center justify-center p-0 ${
                state === "recording" ? "bg-destructive text-destructive-foreground" : "bg-primary text-primary-foreground hover:scale-105"
              }`}
            >
              {state === "recording" ? <Square className="w-10 h-10" fill="currentColor" /> : <Mic className="w-12 h-12" strokeWidth={2.5} />}
            </button>
            {state === "recording" && <p className="text-sm font-black uppercase tracking-widest text-muted-foreground">Tap to stop</p>}

            {state === "idle" && (
              <>
                <div className="relative w-64 flex items-center justify-center">
                  <span className="absolute inset-x-0 top-1/2 border-t-2 border-foreground/15" />
                  <span className="relative px-4 bg-background text-xs uppercase tracking-[0.2em] font-black text-muted-foreground">or</span>
                </div>
                <label
                  className={`cursor-pointer brutal-card p-5 flex items-center gap-4 w-80 text-left transition-colors ${
                    dragging ? "bg-mint" : "bg-secondary hover:bg-secondary/80"
                  }`}
                >
                  <span className="w-11 h-11 rounded-full bg-background brutal-border flex items-center justify-center shrink-0">
                    <Upload className="w-5 h-5" />
                  </span>
                  <span>
                    <span className="block font-black text-sm uppercase">{dragging ? "Drop to analyze" : "Upload or drop audio"}</span>
                    <span className="block text-xs text-foreground/70 font-semibold">MP3, WAV, M4A, WebM · up to 50 MB</span>
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="sr-only"
                    accept="audio/*,.m4a,.webm,.opus"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) upload(f);
                    }}
                  />
                </label>
              </>
            )}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
};

export default Record;
