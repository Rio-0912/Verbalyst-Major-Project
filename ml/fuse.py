"""
Fusion (pipeline v2): attach frame-accurate acoustics to every word and segment.

Everything happens in memory — the old version round-tripped through shared
files in outputs/, so two concurrent uploads could overwrite each other.

Output keeps every v1 key (rms_energy, mean_pitch_hz, pitch_variance, is_pause)
and adds:
  word.acoustics:   loudness_db (rel. to speaker's loud speech), pitch_st
                    (semitones vs. speaker median), voiced_ratio
  segment summary:  the above + pitch_std_st, pitch_range_st
"""
import json
import os

import numpy as np

from extract_acoustics import SILENCE_DB


def _span_features(frames: dict, t0: float, t1: float, median_f0: float, detailed: bool) -> dict:
    times = frames["times"]
    m = (times >= t0) & (times < t1)
    if not m.any():
        # Very short word: take the nearest frame.
        idx = int(np.clip(np.searchsorted(times, (t0 + t1) / 2), 0, len(times) - 1))
        m = np.zeros_like(times, dtype=bool)
        m[idx] = True

    rms = frames["rms"][m]
    rel_db = frames["rel_db"][m]
    f0 = frames["f0"][m]
    voiced = f0[~np.isnan(f0)]

    loud = float(np.mean(rel_db))
    feats = {
        "rms_energy": round(float(np.mean(rms)), 6),
        "mean_pitch_hz": round(float(np.median(voiced)) if len(voiced) else 0.0, 3),
        "pitch_variance": round(float(np.var(voiced)) if len(voiced) else 0.0, 3),
        "is_pause": bool(float(np.median(rel_db)) < SILENCE_DB),
        "loudness_db": round(loud, 2),
        "voiced_ratio": round(float(len(voiced) / len(f0)), 3),
        "pitch_st": (
            round(float(12.0 * np.log2(np.median(voiced) / median_f0)), 3)
            if len(voiced) and median_f0 > 0 else None
        ),
    }
    if detailed:
        if len(voiced) > 5 and median_f0 > 0:
            st = 12.0 * np.log2(voiced / median_f0)
            feats["pitch_std_st"] = round(float(np.std(st)), 3)
            feats["pitch_range_st"] = round(float(np.percentile(st, 90) - np.percentile(st, 10)), 3)
        else:
            feats["pitch_std_st"] = 0.0
            feats["pitch_range_st"] = 0.0
    return feats


SPEECH_DB = -30.0     # frame counts as "speech" for boundary refinement
MIN_WORD_S = 0.08


def _refine_span(frames: dict, t0: float, t1: float) -> tuple:
    """Whisper often stretches the first word of a segment back over the
    preceding silence. Shrink [t0, t1] to the frames that actually contain
    speech energy, so pauses and speaking rate are measured correctly."""
    times, rel_db = frames["times"], frames["rel_db"]
    m = (times >= t0) & (times < t1) & (rel_db > SPEECH_DB)
    if not m.any():
        return t0, t1
    idx = np.nonzero(m)[0]
    hop = float(times[1] - times[0]) if len(times) > 1 else 0.01
    new0, new1 = float(times[idx[0]]), float(times[idx[-1]]) + hop
    if new1 - new0 < MIN_WORD_S:
        return t0, t1
    return round(max(t0, new0), 3), round(min(t1, new1), 3)


def _is_hallucination(seg: dict, frames: dict) -> bool:
    """Whisper invents text ("Thank you for watching.") over silence/noise.
    Drop segments with no voiced, audible frames at all."""
    times = frames["times"]
    m = (times >= seg["start"]) & (times < max(seg["end"], seg["start"] + 0.05))
    if not m.any():
        return True
    audible = frames["rel_db"][m] > SPEECH_DB
    voiced = ~np.isnan(frames["f0"][m])
    return not bool((audible & voiced).any())


def fuse(segments: list, acoustics: dict) -> list:
    frames = acoustics["frames"]
    median_f0 = acoustics["profile"]["median_pitch_hz"]
    fused = []
    for seg in segments:
        if _is_hallucination(seg, frames):
            print(f"  Dropping likely hallucinated segment: {seg['text']!r}", flush=True)
            continue
        words = []
        for w in seg["words"]:
            s, e = _refine_span(frames, w["start"], w["end"])
            words.append({
                "word": w["word"],
                "start": s,
                "end": e,
                "raw_start": w["start"],
                "raw_end": w["end"],
                "probability": w["probability"],
                "acoustics": _span_features(frames, s, e, median_f0, detailed=False),
            })
        if not words:
            continue
        seg_start, seg_end = words[0]["start"], max(w["end"] for w in words)
        fused.append({
            "start": seg_start,
            "end": seg_end,
            "text": seg["text"],
            "acoustic_summary": _span_features(frames, seg_start, seg_end, median_f0, detailed=True),
            "words": words,
        })
    return fused


if __name__ == "__main__":
    # Offline check: re-fuse the saved Whisper output with fresh acoustics.
    #   python fuse.py ./audio.mp3
    import sys
    from extract_acoustics import extract_acoustics

    audio = sys.argv[1] if len(sys.argv) > 1 else "./audio.mp3"
    with open(os.path.join("outputs", "segments.json")) as f:
        segments = json.load(f)
    ac = extract_acoustics(audio)
    fused = fuse(segments, ac)
    with open(os.path.join("outputs", "fused.json"), "w") as f:
        json.dump(fused, f, indent=2)
    print(json.dumps(ac["profile"], indent=2))
    print(f"Fusion complete: {len(fused)} segments")
