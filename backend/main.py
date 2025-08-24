from fastapi import FastAPI, File, UploadFile, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from PIL import Image
import shutil, os, hashlib, sqlite3, io
from yolo_infer import classify_image, _load_yolo_model
from reward_model import load_reward_model, compute_reward
from utils import DirtinessIndex, draw_boxes
import imagehash
from datetime import datetime

app = FastAPI()
app.mount("/uploads", StaticFiles(directory="backend/uploads"), name="uploads")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# --- Paths and Models ---
yolo_model_path = "backend/best.pt"
reward_model_path = os.path.join("backend", "reward", "model.pkl")
dirtiness_data_path = os.path.join("backend", "data", "dirtiness_points.json")
UPLOAD_DIR = "backend/uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)
_load_yolo_model(yolo_model_path)
reward_model = load_reward_model(model_path=reward_model_path)
try:
    dirtiness_service = DirtinessIndex(data_path=dirtiness_data_path)
except Exception as e:
    print(f"⚠️ Dirtiness service not loaded properly: {e}")
    dirtiness_service = None

# --- DB Setup for Duplicates ---
conn = sqlite3.connect("hashes.db", check_same_thread=False)
cur = conn.cursor()
cur.execute("""
CREATE TABLE IF NOT EXISTS uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    sha256 TEXT UNIQUE,
    phash TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
)
""")
conn.commit()

# --- Hash Utils ---
def file_sha256(file_bytes: bytes) -> str:
    return hashlib.sha256(file_bytes).hexdigest()

def get_phash(file_bytes: bytes):
    img = Image.open(io.BytesIO(file_bytes))
    return imagehash.phash(img)

def hamming_distance(hash1, hash2) -> int:
    return abs(hash1 - hash2)

# --- API Routes ---
@app.get("/api/dirtiness-points")
def get_dirtiness_points():
    if dirtiness_service:
        return dirtiness_service.get_points()
    return {"error": "Dirtiness service not available"}

@app.post("/predict/")
async def predict(
    file: UploadFile = File(...),
    citizen_type: str = Form(...),
    lat: float = Form(...),
    lng: float = Form(...),
    user_id: str = Form("anonymous")  # could be wallet address
):
    file_bytes = await file.read()

    # 1. Exact duplicate check
    sha = file_sha256(file_bytes)
    cur.execute("SELECT * FROM uploads WHERE sha256 = ?", (sha,))
    if cur.fetchone():
        raise HTTPException(status_code=400, detail="Duplicate image (exact match)")

    # 2. Perceptual duplicate check
    phash = get_phash(file_bytes)
    cur.execute("SELECT phash FROM uploads")
    for (stored_phash,) in cur.fetchall():
        stored_hash = imagehash.hex_to_hash(stored_phash)
        if hamming_distance(phash, stored_hash) < 5:  # threshold tweakable
            raise HTTPException(status_code=400, detail="Duplicate image (near match)")

    # 3. Save file
    file_path = os.path.join(UPLOAD_DIR, file.filename)
    with open(file_path, "wb") as buffer:
        buffer.write(file_bytes)

    # 4. Store hashes in DB
    cur.execute(
        "INSERT INTO uploads (user_id, sha256, phash, timestamp) VALUES (?, ?, ?, ?)",
        (user_id, sha, str(phash), datetime.utcnow())
    )
    conn.commit()

    # 5. Run ML inference
    pil_img = Image.open(file_path)
    trash_type, confidence, detections, raw_results = classify_image(pil_img)
    result_image_url = draw_boxes(file_path, raw_results[0] if raw_results else None)

    cleanliness_score = 0.5
    if dirtiness_service and lat and lng:
        cleanliness_score = dirtiness_service.get_index(lat, lng)

    item_count = len(detections) if detections else 0
    total_reward_value, base_reward, cleanliness_bonus, reward_label_type = compute_reward(
        reward_model, citizen_type, trash_type, cleanliness_score, item_count
    )
    reward_label = f"₹{total_reward_value:.2f} {reward_label_type}"

    return {
        "reward": reward_label,
        "base_reward": round(base_reward, 2),
        "cleanliness_bonus": round(cleanliness_bonus, 2),
        "lat": lat,
        "lng": lng,
        "cleanliness_score": cleanliness_score,
        "trash_type": trash_type,
        "detections": detections,
        "result_image_url": result_image_url,
        "citizen_type": citizen_type
    }
