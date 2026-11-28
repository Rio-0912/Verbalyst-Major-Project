"""
Learn a calibrated "overall delivery" score from real user self-ratings.

Why this exists
---------------
Verbalyst's scores are expert rules (src/lib/analysis.ts). Rules are a good
start but the weights are guesses. Every report now stores:
  * `metrics`      - a 23-number feature vector (WPM, fillers/min, pitch spread
                     in semitones, trail-off ratio, recognition confidence, ...)
  * `scores`       - the rule-based scores
  * `user_rating`  - the speaker's own 1-5 rating ("how did that actually go?")

Once enough rated sessions exist, this script fits a regularised model mapping
metrics -> rating, and reports whether it beats the rule-based score on held-out
data. It refuses to train on too little data rather than produce a fake model.

Usage (laptop or HPC, CPU is plenty):
    pip install -r train-requirements.txt
    MONGO_URI=... MONGO_DB_NAME=... python train_scorer.py [--min-samples 40]

Output: models/scorer.json (weights, feature scaling, CV metrics). The weights
can then replace SCORE_WEIGHTS / be applied in analysis.ts.
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone

import numpy as np

FEATURES = [
    "wpm", "articulation_rate", "wpm_variability", "pitch_std_st", "pitch_range_st",
    "loudness_std_db", "soft_word_ratio", "trail_off_ratio", "fillers_per_min",
    "repetition_count", "hesitation_pause_count", "freeze_count", "pause_ratio",
    "avg_confidence", "low_confidence_count", "total_duration",
]


def load_rows(uri: str, db_name: str):
    from pymongo import MongoClient
    import certifi

    coll = MongoClient(uri, tlsCAFile=certifi.where())[db_name]["analyses"]
    cur = coll.find(
        {"user_rating": {"$exists": True}, "metrics": {"$exists": True}},
        {"metrics": 1, "user_rating": 1, "scores": 1},
    )
    X, y, baseline = [], [], []
    for d in cur:
        m = d.get("metrics") or {}
        row = [m.get(f) for f in FEATURES]
        if any(v is None for v in row):
            continue
        X.append([float(v) for v in row])
        y.append(float(d["user_rating"]))
        baseline.append(float((d.get("scores") or {}).get("overall", np.nan)))
    return np.array(X), np.array(y), np.array(baseline)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-samples", type=int, default=40)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "models", "scorer.json"))
    args = ap.parse_args()

    uri = os.getenv("MONGO_URI")
    if not uri:
        sys.exit("Set MONGO_URI (and MONGO_DB_NAME) to the Verbalyst database.")
    X, y, base = load_rows(uri, os.getenv("MONGO_DB_NAME", "verbalyst"))
    print(f"Found {len(y)} rated sessions with feature vectors.")
    if len(y) < args.min_samples:
        sys.exit(
            f"Need at least {args.min_samples} rated sessions to train honestly "
            f"(have {len(y)}). Keep rating reports in the app, then re-run."
        )

    from sklearn.linear_model import RidgeCV
    from sklearn.model_selection import KFold, cross_val_predict
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler
    from scipy.stats import spearmanr

    model = make_pipeline(StandardScaler(), RidgeCV(alphas=np.logspace(-2, 3, 30)))
    cv = KFold(n_splits=min(5, len(y)), shuffle=True, random_state=0)
    pred = cross_val_predict(model, X, y, cv=cv)

    mae = float(np.mean(np.abs(pred - y)))
    rho_model = float(spearmanr(pred, y).correlation)
    ok = ~np.isnan(base)
    rho_rules = float(spearmanr(base[ok], y[ok]).correlation) if ok.sum() > 3 else float("nan")
    print(f"Cross-validated MAE: {mae:.2f} stars")
    print(f"Spearman rho vs. user rating  learned model: {rho_model:.3f}   rule-based score: {rho_rules:.3f}")

    model.fit(X, y)
    scaler, ridge = model.named_steps["standardscaler"], model.named_steps["ridgecv"]
    weights = dict(sorted(zip(FEATURES, ridge.coef_.tolist()), key=lambda kv: -abs(kv[1])))
    print("Most influential features:")
    for k, v in list(weights.items())[:8]:
        print(f"  {k:24s} {v:+.3f}")

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w") as f:
        json.dump({
            "trained_at": datetime.now(timezone.utc).isoformat(),
            "n_samples": int(len(y)),
            "features": FEATURES,
            "mean": scaler.mean_.tolist(),
            "scale": scaler.scale_.tolist(),
            "coef": ridge.coef_.tolist(),
            "intercept": float(ridge.intercept_),
            "alpha": float(ridge.alpha_),
            "cv": {"mae": mae, "spearman_model": rho_model, "spearman_rules": rho_rules},
            "beats_rules": bool(rho_model > rho_rules),
        }, f, indent=2)
    print(f"Saved {args.out}")
    if not rho_model > rho_rules:
        print("NOTE: the learned model does not beat the rule-based score yet. Keep the rules.")


if __name__ == "__main__":
    main()
