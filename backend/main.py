from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import Any, Optional
from datetime import datetime, timezone
from bson import ObjectId
import httpx
import os
import tempfile
import cloudinary
import cloudinary.uploader
from dotenv import load_dotenv
from database import db

load_dotenv()

app = FastAPI(title="Verbalyst Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",")],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# The ML server (ml/main.py), usually the HPC node. Must not be this backend's own port.
GPU_API_URL = os.getenv("GPU_API_URL", "http://127.0.0.1:8001")
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "50"))
AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".webm", ".ogg", ".flac", ".aac", ".mp4", ".opus"}
CLOUDINARY_ENABLED = bool(os.getenv("CLOUDINARY_CLOUD_NAME") and os.getenv("CLOUDINARY_API_KEY"))
analyses_collection = db["analyses"]

# Light summary returned by the list endpoint (Dashboard / Progress).
SUMMARY_PROJECTION = {"fused": 0, "words": 0, "acoustics": 0, "segments": 0}

cloudinary.config(
    cloud_name=os.getenv("CLOUDINARY_CLOUD_NAME"),
    api_key=os.getenv("CLOUDINARY_API_KEY"),
    api_secret=os.getenv("CLOUDINARY_API_SECRET"),
)


def upload_to_cloudinary(file_content: bytes, filename: str) -> dict:
    with tempfile.NamedTemporaryFile(delete=False, suffix=os.path.splitext(filename)[1]) as tmp:
        tmp.write(file_content)
        tmp_path = tmp.name

    try:
        result = cloudinary.uploader.upload(
            tmp_path,
            resource_type="video",
            folder="verbalyst/audio",
            public_id=f"{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}_{os.path.splitext(filename)[0]}",
        )
        return {
            "url": result.get("secure_url"),
            "public_id": result.get("public_id"),
            "duration": result.get("duration"),
        }
    finally:
        os.remove(tmp_path)


@app.get("/")
def read_root():
    return {"message": "Welcome to the Verbalyst Backend", "gpu_api": GPU_API_URL}


def _is_audio(file: UploadFile) -> bool:
    ctype = (file.content_type or "").lower()
    ext = os.path.splitext(file.filename or "")[1].lower()
    # Browsers label recorded/opus/m4a audio inconsistently (audio/webm, video/webm, video/mp4...).
    return ctype.startswith("audio/") or ext in AUDIO_EXTENSIONS or ctype in {"video/webm", "video/mp4"}


def _oid(analysis_id: str) -> ObjectId:
    if not ObjectId.is_valid(analysis_id):
        raise HTTPException(status_code=400, detail="Invalid analysis ID")
    return ObjectId(analysis_id)


@app.get("/api/health")
async def health():
    ml = {"reachable": False}
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            r = await client.get(f"{GPU_API_URL.rstrip('/')}/health")
            if r.status_code == 200:
                ml = {"reachable": True, **r.json()}
    except Exception:
        pass
    return {"backend": "ok", "ml_server": ml, "cloudinary": CLOUDINARY_ENABLED}


@app.post("/api/process-audio")
async def process_audio(file: UploadFile = File(...)):
    if not _is_audio(file):
        raise HTTPException(status_code=400, detail="File must be an audio file")

    file_content = await file.read()
    if len(file_content) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    if len(file_content) > MAX_UPLOAD_MB * 1024 * 1024:
        raise HTTPException(status_code=413, detail=f"File is larger than {MAX_UPLOAD_MB} MB")

    cloud_data: dict = {}
    if CLOUDINARY_ENABLED:
        try:
            cloud_data = await run_in_threadpool(
                upload_to_cloudinary, file_content, file.filename or "audio.mp3"
            )
        except Exception as e:  # storage failure shouldn't block the analysis
            print(f"Cloudinary upload failed: {e}", flush=True)

    gpu_url = f"{GPU_API_URL.rstrip('/')}/audio"
    files = {"file": (file.filename, file_content, file.content_type)}

    try:
        async with httpx.AsyncClient(timeout=300.0) as client:
            response = await client.post(gpu_url, files=files)

            if response.status_code != 200:
                raise HTTPException(
                    status_code=response.status_code,
                    detail=f"ML server error: {response.text}",
                )

            ml_data = response.json()
    except httpx.ConnectError:
        raise HTTPException(
            status_code=503,
            detail=f"GPU server is not reachable at {gpu_url}. Make sure the ML server is running.",
        )
    except httpx.ReadTimeout:
        raise HTTPException(
            status_code=504,
            detail="GPU server timed out. The audio file may be too large or the server is overloaded.",
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    doc = {
        "filename": file.filename,
        "created_at": datetime.now(timezone.utc),
        "audio_url": cloud_data.get("url"),
        "audio_public_id": cloud_data.get("public_id"),
        "audio_duration": cloud_data.get("duration"),
        "language": ml_data.get("language"),
        "language_probability": ml_data.get("language_probability"),
        "processing_time": ml_data.get("processing_time"),
        "total_pipeline_time": ml_data.get("total_pipeline_time"),
        "segments": ml_data.get("segments", []),
        "words": ml_data.get("words", []),
        "acoustics": ml_data.get("acoustics", []),
        "fused": ml_data.get("fused", []),
        "pipeline_version": ml_data.get("pipeline_version", 1),
        "speaker_profile": ml_data.get("speaker_profile"),
    }

    result = await analyses_collection.insert_one(doc)
    doc_id = str(result.inserted_id)

    return {
        "status": "success",
        "source": "gpu_pipeline",
        "analysis_id": doc_id,
        "filename": file.filename,
        "audio_url": cloud_data.get("url"),
        "language": ml_data.get("language"),
        "language_probability": ml_data.get("language_probability"),
        "processing_time": ml_data.get("processing_time"),
        "total_pipeline_time": ml_data.get("total_pipeline_time"),
        "pipeline_version": ml_data.get("pipeline_version", 1),
        "speaker_profile": ml_data.get("speaker_profile"),
        "fused": ml_data.get("fused", []),
    }


@app.get("/api/analyses")
async def list_analyses(limit: int = 100):
    cursor = (
        analyses_collection.find({}, SUMMARY_PROJECTION)
        .sort("created_at", -1)
        .limit(max(1, min(limit, 500)))
    )
    results = []
    async for doc in cursor:
        doc["_id"] = str(doc["_id"])
        results.append(doc)
    return results


@app.get("/api/analyses/{analysis_id}")
async def get_analysis(analysis_id: str):
    doc = await analyses_collection.find_one({"_id": _oid(analysis_id)})
    if not doc:
        raise HTTPException(status_code=404, detail="Analysis not found")
    doc["_id"] = str(doc["_id"])
    return doc


class ScoresIn(BaseModel):
    scores: dict[str, float]
    metrics: dict[str, Any] = Field(default_factory=dict)
    scoring_version: int = 2


@app.put("/api/analyses/{analysis_id}/scores")
async def save_scores(analysis_id: str, body: ScoresIn):
    """The frontend scoring engine (src/lib/analysis.ts) is the single source of
    truth for scores. It writes them back here so Dashboard/Progress can chart
    history and ml/train_scorer.py has feature vectors to learn from."""
    res = await analyses_collection.update_one(
        {"_id": _oid(analysis_id)},
        {"$set": {
            "scores": body.scores,
            "metrics": body.metrics,
            "scoring_version": body.scoring_version,
            "scored_at": datetime.now(timezone.utc),
        }},
    )
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Analysis not found")
    return {"status": "ok"}


class FeedbackIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    note: Optional[str] = Field(default=None, max_length=1000)


@app.put("/api/analyses/{analysis_id}/feedback")
async def save_feedback(analysis_id: str, body: FeedbackIn):
    """Self-rating label ("how well did that speech actually go?", 1-5).
    These labels are the training targets for ml/train_scorer.py."""
    res = await analyses_collection.update_one(
        {"_id": _oid(analysis_id)},
        {"$set": {
            "user_rating": body.rating,
            "user_note": body.note,
            "rated_at": datetime.now(timezone.utc),
        }},
    )
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Analysis not found")
    return {"status": "ok"}


@app.delete("/api/analyses/{analysis_id}")
async def delete_analysis(analysis_id: str):
    doc = await analyses_collection.find_one_and_delete({"_id": _oid(analysis_id)})
    if not doc:
        raise HTTPException(status_code=404, detail="Analysis not found")
    if CLOUDINARY_ENABLED and doc.get("audio_public_id"):
        try:
            await run_in_threadpool(
                cloudinary.uploader.destroy, doc["audio_public_id"], resource_type="video"
            )
        except Exception as e:
            print(f"Cloudinary delete failed: {e}", flush=True)
    return {"status": "deleted"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
