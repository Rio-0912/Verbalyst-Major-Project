import { describe, it, expect } from "vitest";
import { analyzeData, detectFillers, metricsForStorage, FusedSegment, FusedWord, SpeakerProfile } from "@/lib/analysis";
import v1 from "./fixtures/v1.json";
import sample from "@/lib/sampleData.json";

const word = (w: string, start: number, end: number, extra: Partial<FusedWord["acoustics"]> = {}): FusedWord => ({
  word: w,
  start,
  end,
  probability: 0.95,
  acoustics: { rms_energy: 0.02, mean_pitch_hz: 150, pitch_variance: 100, is_pause: false, loudness_db: -5, pitch_st: 0, ...extra },
});

const seg = (words: FusedWord[]): FusedSegment => ({
  start: words[0].start,
  end: words[words.length - 1].end,
  text: words.map((w) => w.word).join(" "),
  acoustic_summary: words[0].acoustics,
  words,
});

describe("scoring engine", () => {
  it("scores legacy (v1) data without crashing and within range", () => {
    const r = analyzeData(v1 as FusedSegment[]);
    expect(r.metrics.pipelineVersion).toBe(1);
    for (const v of Object.values(r.scores)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }
    expect(r.insights.length).toBeGreaterThan(0);
  });

  it("scores v2 data using frame-accurate fields and speaker profile", () => {
    const s = sample as { fused: FusedSegment[]; speaker_profile: SpeakerProfile };
    const r = analyzeData(s.fused, s.speaker_profile);
    expect(r.metrics.pipelineVersion).toBe(2);
    expect(r.metrics.pitchStdSt).toBeCloseTo(s.speaker_profile.pitch_std_st, 3);
    expect(r.wpm).toBeGreaterThan(80);
    expect(r.wpm).toBeLessThan(200);
    // hallucinated "Thank you for watching." must have been dropped by the pipeline
    expect(r.allWords.map((w) => w.word).join(" ")).not.toMatch(/watching/);
  });

  it("detects hesitation fillers and discourse 'like,' but not content 'like'", () => {
    const words = [
      word("Um,", 0, 0.3), word("I", 0.4, 0.5), word("like", 0.5, 0.8), word("pizza.", 0.8, 1.2),
      word("It's,", 1.5, 1.8), word("like,", 1.8, 2.0), word("uh", 2.1, 2.3), word("great,", 2.4, 2.8),
      word("you", 2.9, 3.0), word("know,", 3.0, 3.2),
    ];
    const f = detectFillers(words);
    expect([...f].sort((a, b) => a - b)).toEqual([0, 5, 6, 8, 9]);
  });

  it("penalises fillers and repetitions in fluency", () => {
    const clean: FusedWord[] = [];
    const messy: FusedWord[] = [];
    let t = 0;
    for (let i = 0; i < 60; i++) {
      clean.push(word(i % 8 === 7 ? "point." : "word", t, t + 0.3));
      messy.push(word(i % 5 === 0 ? "um" : i % 7 === 0 ? "the" : "word", t, t + 0.3));
      if (i % 7 === 0) messy.push(word("the", t + 0.31, t + 0.4));
      t += 0.42;
    }
    const a = analyzeData([seg(clean)]);
    const b = analyzeData([seg(messy)]);
    expect(b.metrics.fillerCount).toBeGreaterThan(5);
    expect(b.metrics.repetitionCount).toBeGreaterThan(0);
    expect(b.scores.fluency).toBeLessThan(a.scores.fluency - 20);
  });

  it("rewards pitch variation regardless of voice register (semitones, not Hz)", () => {
    const mk = (base: number, spread: number) => {
      const ws: FusedWord[] = [];
      for (let i = 0; i < 40; i++) {
        const st = spread * Math.sin(i);
        ws.push(word("w", i * 0.4, i * 0.4 + 0.3, { pitch_st: undefined, loudness_db: undefined, mean_pitch_hz: base * 2 ** (st / 12) }));
      }
      return analyzeData([seg(ws)]).scores.expressiveness;
    };
    // a low voice and a high voice with the same relative movement score the same
    expect(Math.abs(mk(100, 4) - mk(220, 4))).toBeLessThanOrEqual(1);
    expect(mk(150, 5)).toBeGreaterThan(mk(150, 1) + 30);
  });

  it("produces a flat storable feature vector", () => {
    const r = analyzeData(v1 as FusedSegment[]);
    const m = metricsForStorage(r.metrics);
    expect(Object.values(m).every((v) => v === null || typeof v === "number")).toBe(true);
  });
});
