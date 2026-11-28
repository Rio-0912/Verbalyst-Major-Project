# Verbalyst

AI speech coach. Record or upload a talk and get a scored report on pacing, fluency, expressiveness,
projection and clarity, with timestamped coaching tips, an annotated transcript and progress tracking.

```
frontend (React/Vite)  ──►  backend (FastAPI + MongoDB + Cloudinary)  ──►  ml (FastAPI on GPU/HPC)
     scoring engine              storage, scores, ratings                  Whisper + pYIN prosody
```

## Running it

| Part | Command | Notes |
|---|---|---|
| ML server (HPC) | `cd ml && sbatch start.sh` | GPU, `large-v3`. Serves `POST /audio`, `GET /health` |
| ML server (laptop) | `WHISPER_MODEL=base WHISPER_DEVICE=cpu uvicorn main:app --port 8001` | No GPU needed; lower accuracy |
| Backend | `cd backend && uvicorn main:app --port 8000` | Copy `.env.example` → `.env`; set `GPU_API_URL` |
| Frontend | `cd frontend && pnpm install && pnpm dev` | Optional `.env` with `VITE_API_URL` |

## How the analysis works (pipeline v2)

1. **Transcription** — faster-whisper with word timestamps, primed with a filler-laden prompt so
   it transcribes "um / uh / like" verbatim instead of cleaning them up.
2. **Prosody** — audio decoded once to 16 kHz mono; pitch (pYIN, 65–500 Hz) and loudness computed
   on a 10 ms grid over the whole file.
3. **Fusion** — frames aggregated exactly inside each word/segment span. Word boundaries are
   trimmed to where speech energy actually is (Whisper stretches segment-initial words over
   silence), and segments with no voiced audio are dropped (Whisper hallucinations such as
   "Thank you for watching.").
4. **Scoring** (`frontend/src/lib/analysis.ts`, single source of truth) — all speaker-relative:

| Score | Measures |
|---|---|
| Pacing | WPM vs. 120–165 target, rate consistency across sentences, freezes (> 3 s) |
| Fluency | Fillers per minute, repeated words, mid-phrase hesitation pauses |
| Expressiveness | Pitch spread in **semitones** around the speaker's own median (fair to low and high voices), loudness emphasis |
| Projection | Trail-off at sentence ends (final words > 6 dB below sentence), share of barely audible words |
| Clarity | Whisper word confidence, count of unclear words |

Scores and a 23-number feature vector are saved with each analysis; older analyses are re-scored
automatically when the Dashboard/Progress pages load.

## Learning from users

Each report asks *"How did this speech actually feel?"* (1–5). Once ~40 rated sessions exist,
`ml/train_scorer.py` fits a regularised model from the feature vector to those ratings and reports
whether it beats the rule-based score on cross-validation before you adopt it.

## Tests

```
cd frontend && pnpm test          # scoring engine unit tests
cd ml && python fuse.py audio.mp3  # re-run prosody + fusion on the saved Whisper output
```
