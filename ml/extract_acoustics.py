"""
Frame-level acoustic feature extraction (pipeline v2).

Instead of running pyin separately on independent 0.5 s chunks (slow, smears
features across neighbouring words, absolute thresholds that depend on mic
gain), we decode once to 16 kHz mono, then compute pitch and loudness on a
fine 10 ms grid over the whole file. `fuse.py` aggregates these frames exactly
inside each word / segment span.

All loudness values are *relative* to the speaker's own loud speech (95th
percentile of frame dB), so scores do not depend on microphone gain.
"""
import json
import os

import av
import librosa
import numpy as np

SR = 16000
HOP = 160            # 10 ms
FRAME = 1024         # 64 ms analysis window (>= 2 periods of 65 Hz)
FMIN = 65.0          # speech pitch range — narrower than C2..C7 to avoid octave errors
FMAX = 500.0
SILENCE_DB = -35.0   # frames this far below loud speech are treated as silence


def load_audio(audio_path: str) -> np.ndarray:
    """Decode any container/codec PyAV understands (mp3, wav, m4a, webm/opus, ogg)
    to float32 mono at 16 kHz."""
    container = av.open(audio_path)
    try:
        stream = container.streams.audio[0]
        resampler = av.AudioResampler(format="flt", layout="mono", rate=SR)
        chunks = []
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                chunks.append(out.to_ndarray().reshape(-1))
        for out in resampler.resample(None):  # flush
            chunks.append(out.to_ndarray().reshape(-1))
    finally:
        container.close()
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32)


def extract_frames(y: np.ndarray) -> dict:
    """Return per-frame arrays on a 10 ms grid."""
    if len(y) < FRAME:
        y = np.pad(y, (0, FRAME - len(y)))

    rms = librosa.feature.rms(y=y, frame_length=FRAME, hop_length=HOP)[0]
    db = 20.0 * np.log10(rms + 1e-10)
    ref_db = float(np.percentile(db, 95))
    rel_db = db - ref_db

    f0, voiced_flag, voiced_prob = librosa.pyin(
        y, fmin=FMIN, fmax=FMAX, sr=SR, frame_length=FRAME, hop_length=HOP
    )
    n = min(len(rms), len(f0))
    rms, rel_db, f0, voiced_flag = rms[:n], rel_db[:n], f0[:n], voiced_flag[:n]
    # Only trust pitch where the frame is voiced AND not silence.
    f0 = np.where(voiced_flag & (rel_db > SILENCE_DB), f0, np.nan)

    times = librosa.frames_to_time(np.arange(n), sr=SR, hop_length=HOP)
    return {"times": times, "rms": rms, "rel_db": rel_db, "f0": f0}


def speaker_profile(frames: dict) -> dict:
    """Global, gain-independent description of the speaker's voice."""
    f0 = frames["f0"]
    voiced = f0[~np.isnan(f0)]
    rel_db = frames["rel_db"]
    speech = rel_db[rel_db > SILENCE_DB]

    if len(voiced) > 10:
        median_f0 = float(np.median(voiced))
        st = 12.0 * np.log2(voiced / median_f0)
        pitch_std_st = float(np.std(st))
        pitch_range_st = float(np.percentile(st, 90) - np.percentile(st, 10))
    else:
        median_f0, pitch_std_st, pitch_range_st = 0.0, 0.0, 0.0

    # Noise floor vs. loud speech → rough recording SNR (dB).
    noise_floor = float(np.percentile(rel_db, 10))
    return {
        "median_pitch_hz": round(median_f0, 2),
        "pitch_std_st": round(pitch_std_st, 3),
        "pitch_range_st": round(pitch_range_st, 3),
        "loudness_std_db": round(float(np.std(speech)) if len(speech) else 0.0, 3),
        "snr_db": round(-noise_floor, 2),
        "voiced_ratio": round(float(len(voiced) / max(len(f0), 1)), 3),
    }


def legacy_windows(frames: dict, hop_duration: float = 0.5) -> list:
    """Coarse 0.5 s windows, kept so the stored `acoustics` field keeps its shape."""
    times, rms, rel_db, f0 = frames["times"], frames["rms"], frames["rel_db"], frames["f0"]
    if len(times) == 0:
        return []
    total = float(times[-1]) + HOP / SR
    out = []
    for i in range(int(np.ceil(total / hop_duration))):
        t0, t1 = i * hop_duration, min((i + 1) * hop_duration, total)
        m = (times >= t0) & (times < t1)
        v = f0[m]
        v = v[~np.isnan(v)]
        out.append({
            "window_start": round(t0, 3),
            "window_end": round(t1, 3),
            "rms_energy": round(float(np.mean(rms[m])) if m.any() else 0.0, 6),
            "mean_pitch_hz": round(float(np.mean(v)) if len(v) else 0.0, 3),
            "pitch_variance": round(float(np.var(v)) if len(v) else 0.0, 3),
            "is_pause": bool(m.any() and np.median(rel_db[m]) < SILENCE_DB),
        })
    return out


def extract_acoustics(audio_path: str) -> dict:
    print(f"Loading audio: {audio_path}", flush=True)
    y = load_audio(audio_path)
    print(f"Decoded {len(y) / SR:.2f}s @ {SR} Hz", flush=True)
    frames = extract_frames(y)
    profile = speaker_profile(frames)
    print(f"Acoustic extraction complete. {len(frames['times'])} frames. Profile: {profile}", flush=True)
    return {"frames": frames, "profile": profile, "windows": legacy_windows(frames)}


if __name__ == "__main__":
    import sys
    path = sys.argv[1] if len(sys.argv) > 1 else "./audio.mp3"
    result = extract_acoustics(path)
    os.makedirs("outputs", exist_ok=True)
    with open(os.path.join("outputs", "acoustics.json"), "w") as f:
        json.dump(result["windows"], f, indent=2)
    print(json.dumps(result["profile"], indent=2))
