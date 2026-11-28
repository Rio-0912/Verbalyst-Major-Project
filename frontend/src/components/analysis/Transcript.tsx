import { Fragment } from "react";
import { AnalysisResult, Pause } from "@/lib/analysis";

interface TranscriptProps {
  analysis: AnalysisResult;
  currentTime: number;
  onSeek?: (t: number) => void;
}

const PAUSE_STYLE: Record<Pause["kind"], string> = {
  boundary: "bg-mint/40",
  hesitation: "bg-secondary/60",
  freeze: "bg-coral/60",
};

export default function Transcript({ analysis, currentTime, onSeek }: TranscriptProps) {
  const { allWords, pauses, fillerIdx, repetitionIdx, lowConfidenceIdx, wordLoudness } = analysis;
  const pauseAfter = new Map<number, Pause>(
    pauses.filter((p) => p.duration >= 0.5).map((p) => [p.afterIndex, p]),
  );

  return (
    <section className="brutal-card bg-card p-6 md:p-8 mb-8">
      <h2 className="font-display font-black text-xl mb-1">Annotated transcript</h2>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground mb-5 font-semibold">
        <span><b className="text-foreground">Bold</b> = emphasis</span>
        <span className="opacity-60">Faded = too soft</span>
        <span><span className="bg-coral/50 px-1 rounded line-through">um</span> = filler</span>
        <span><span className="underline decoration-wavy decoration-amber-600">word</span> = unclear</span>
        <span><span className="bg-secondary/60 px-1 rounded font-mono">0.8s</span> = hesitation</span>
        <span><span className="bg-mint/40 px-1 rounded font-mono">1.2s</span> = good pause</span>
      </div>

      <div className="bg-background brutal-border rounded-lg p-5 md:p-6 leading-[2.3] text-[15px]">
        {allWords.map((w, i) => {
          const active = currentTime >= w.start && currentTime < w.end + 0.05;
          const loud = wordLoudness[i];
          const cls = [
            "rounded px-0.5 transition-colors",
            onSeek ? "cursor-pointer hover:bg-primary/15" : "",
            active ? "bg-primary text-primary-foreground" : "",
            loud > -4 ? "font-bold" : "",
            loud < -25 ? "opacity-50" : "",
            fillerIdx.has(i) ? "bg-coral/50 line-through decoration-2" : "",
            repetitionIdx.has(i) ? "bg-secondary/60" : "",
            lowConfidenceIdx.has(i) ? "underline decoration-wavy decoration-amber-600 underline-offset-4" : "",
          ].join(" ");
          const pause = pauseAfter.get(i);
          return (
            <Fragment key={i}>
              <span
                className={cls}
                onClick={() => onSeek?.(w.start)}
                title={`${w.start.toFixed(2)}s · ${Math.round(w.probability * 100)}% clear`}
              >
                {w.word}
              </span>{" "}
              {pause && (
                <span className={`inline-block align-middle mx-0.5 px-1.5 leading-5 rounded text-[10px] font-mono font-bold ${PAUSE_STYLE[pause.kind]}`}>
                  {pause.duration.toFixed(1)}s
                </span>
              )}{" "}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}
