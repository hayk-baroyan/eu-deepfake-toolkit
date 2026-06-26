## Project Overview

EU AI Act-focused synthetic media verification toolkit (master thesis). Detects AI-generated images, audio, and video using a local Python ML microservice, a C# gateway that applies routing and ensemble heuristics, and a React frontend with a unified Verification Portal.

## Tech Stack

- **Frontend**: React 19, Vite, Tailwind. Runs on `localhost:5173`.
- **Backend (gateway)**: ASP.NET Core 10 Web API (C#). Runs on `localhost:5262`. Routes uploads, applies rule-based overrides, returns verdict manifest.
- **AI Microservice**: Python 3.10+ FastAPI. Runs on `localhost:8000`. Hosts 5 visual expert models, 1 audio classifier, 1 visual reasoning model, and calls Claude as a fallback.
- **Interop**: HTTP multipart/form-data between all three services.

## Project Structure

```
eu-deepfake-toolkit/
├── ai-microservice/
│   ├── main.py              # FastAPI app — /analyze, /analyze-audio, /analyze-video
│   ├── claude_analyzer.py   # Anthropic Claude fallback (vision + structured JSON output)
│   ├── requirements.txt
│   ├── .env                 # ANTHROPIC_API_KEY — never commit
│   └── .env.example
├── backend/
│   ├── Controllers/
│   │   └── VerificationController.cs  # Routing, heuristic overrides, verdict manifest
│   ├── Program.cs           # ASP.NET bootstrap, CORS for localhost:5173
│   ├── appsettings.json
│   ├── backend.csproj
│   ├── backend.http         # Example HTTP requests
│   └── ffmpeg.exe           # Required dependency for video processing
└── frontend/
    └── src/
        ├── App.jsx                          # Unified Verification Portal (3 tabs)
        ├── components/AiDisclosure.jsx      # AI/REAL badge overlay on media viewer
        ├── components/ProvenanceManifest.jsx # JSON manifest download
        └── services/deepfakeApi.js          # analyzeImage / analyzeAudio API calls
```

## Getting Started (local)

### Prerequisites
- .NET 10 SDK
- Python 3.10+ with pip
- Node.js 18+ with npm

### 1. Python AI Microservice (start first — model loading takes ~60s on CPU)

```bash
cd ai-microservice
python -m venv .venv
.venv\Scripts\activate          # Windows
# source .venv/bin/activate     # macOS/Linux
pip install -U pip
pip install -r requirements.txt
```

Create `ai-microservice/.env`:
```
ANTHROPIC_API_KEY=sk-ant-api03-...
```

```bash
python main.py
# Listening on http://127.0.0.1:8000
```

### 2. C# Gateway

```powershell
cd backend
dotnet run
# Listening on http://localhost:5262
```

### 3. React Frontend

```bash
cd frontend
npm install
npm run dev
# UI at http://localhost:5173
```

## Environment Variables

### Required
| Variable | Service | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | ai-microservice/.env | Claude API key for fallback analysis |

### Optional
| Variable | Service | Purpose |
|---|---|---|
| `VITE_API_URL` | frontend/.env | Override Python microservice URL (default: `http://localhost:8000`) |
| `ASPNETCORE_URLS` | backend | Override gateway listening address |

## AI Models (Python Microservice)

### Visual Experts (5-model ensemble, weighted)
| Model | HuggingFace ID | Weight | Specialty |
|---|---|---|---|
| Face Expert | `prithivMLmods/Deep-Fake-Detector-v2-Model` | 0.15 | Facial deepfakes |
| General Expert | `umm-maybe/AI-image-detector` | 0.25 | General AI image detection |
| Diffusion Expert | `dima806/ai_vs_human_generated_image_detection` | 0.20 | Diffusion model fingerprints |
| Meta Expert | `dima806/deepfake_vs_real_image_detection` | 0.25 | Real vs synthetic |
| Faceswap Expert | `Wvolf/ViT_Deepfake_Detection` | 0.15 | Face swap detection |

### Visual Reasoning
- `OpenGVLab/InternVL2-2B` — multimodal reasoning model, runs on CPU, produces natural-language forensic analysis

### Audio Classifier
- `mo-thecreator/deepfake-audio-detection` — spectrogram-based voice clone / TTS detection

### Claude Fallback
- `claude-haiku-4-5-20251001` — invoked when ensemble experts disagree (`model_disagreement > 0.25`) or score is in gray zone (`0.10 < weighted_score < 0.45`). Also invoked for audio when model confidence < 72%.

## Architecture & Data Flow

```
User uploads file
    │
    ▼
React frontend (localhost:5173)
    │  POST multipart/form-data
    ▼
C# Gateway (localhost:5262)  /api/verification/upload
    │  MIME/extension routing
    ├─► /analyze          (images)
    ├─► /analyze-audio    (mp3, wav)
    └─► /analyze-video    (mp4)
    │
    ▼
Python Microservice (localhost:8000)
    │
    ├─ Image: 5 HF pipelines + InternVL2 reasoning
    │       → Claude escalation if disagreement > 0.25 or gray zone
    │
    ├─ Audio: Spectrogram classifier
    │       → Claude escalation if model confidence < 0.72
    │
    └─ Video: Extract 1 frame/30 → run 5 HF pipelines per frame
              → Claude escalation per frame if disagreement or gray zone
              → Blend Claude verdict (50%) with ensemble avg (50%)
    │
    ▼
C# Gateway applies rule-based overrides (VerificationController.cs)
    │  Returns: { is_synthetic, confidence, explanation, pipeline, timestamp }
    ▼
React frontend renders verdict badge + forensic report panel
```

## Verdict Thresholds

| Signal | Threshold | Action |
|---|---|---|
| `weighted_fake_score > 0.45` | image/video | → `is_synthetic = true` |
| `audio confidence > 0.55` | audio | → `is_synthetic = true` |
| `model_disagreement > 0.25` | image | → escalate to Claude |
| `0.10 < weighted_score < 0.45` | image | → escalate to Claude (gray zone) |
| `audio model_confidence < 0.72` | audio | → escalate to Claude |

## C# Override Rules (VerificationController.cs)

Applied in this order after computing the base `weighted_fake_score`:

1. **Computational Photography Exception**: `scoreFace > 0.50 && scoreGeneral ≤ 0.03 && scoreDiffusion ≤ 0.02` → deflate score (facial smoothing from real cameras)
2. **Digital Spoofing**: `scoreGeneral > 0.75` → `= scoreGeneral` (screen recording / screenshot artifacts)
3. **Critical Facial Manipulation**: `scoreFace > 0.85 && scoreDiffusion > 0.05` → `= scoreFace`
4. **Multi-Signal Consensus**: `scoreFace > 0.25 && scoreGeneral > 0.20 && scoreDiffusion > 0.05` → `face×0.45 + general×0.35 + diffusion×0.20`
5. **Generational Evasion**: `scoreFace > 0.30 && scoreGeneral > 0.15 && scoreDiffusion < 0.15` → `face×0.60 + general×0.40`
6. **Ultra-Stealth AI**: `scoreFace > 0.25 && 0.04 ≤ scoreGeneral < 0.20 && scoreDiffusion < 0.15` → `min(scoreFace × 1.8, 1.0)`

## Known Limitations

- **CPU-only**: All models run on CPU. Image analysis takes ~10–30s; video analysis (frame-by-frame) can take several minutes. GPU deployment would require CUDA setup and `device=0` in pipeline calls.
- **InternVL2 + transformers version lock**: `transformers==4.44.2` must be pinned. Versions ≥4.46 break InternVL2's `all_tied_weights_keys` API.
- **Modern diffusion evasion**: State-of-the-art latent diffusion models (SDXL, Flux) can suppress spectral noise fingerprints that `dima806/ai_vs_human_generated_image_detection` detects. The generational evasion override in C# partially compensates.
- **Face swap gap**: `Wvolf/ViT_Deepfake_Detection` improves face swap coverage but ViT-based models still underperform on high-quality GAN face swaps that preserve texture statistics.
- **Audio limitations**: `mo-thecreator/deepfake-audio-detection` is trained primarily on TTS and voice cloning. Adversarially crafted synthetic audio or non-English speech may evade detection.
- **Verdict is probabilistic**: `is_synthetic` is a heuristic judgment, not legal proof. Always use `explanation` for human review per EU AI Act transparency requirements.
- **50MB upload limit**: Enforced client-side. Large videos with many frames increase analysis time linearly.

## Ports & CORS

| Service | Port | Notes |
|---|---|---|
| Frontend | 5173 | Vite dev server default |
| Gateway | 5262 | CORS allowlist: `http://localhost:5173` only |
| Python microservice | 8000 | Not directly accessible from browser (gateway-only) |

If you change any port, update: CORS in `Program.cs`, gateway URLs in `VerificationController.cs`, frontend URLs in `App.jsx` and `services/deepfakeApi.js`.

## Key Files

| File | Purpose |
|---|---|
| `ai-microservice/main.py` | All three detection endpoints and model loading |
| `ai-microservice/claude_analyzer.py` | Claude vision API wrapper with structured JSON parsing |
| `backend/Controllers/VerificationController.cs` | Routing, heuristic overrides, response shaping |
| `backend/Program.cs` | ASP.NET bootstrap and CORS |
| `frontend/src/App.jsx` | Full Verification Portal: tabs, media viewer, results panel |
| `frontend/src/components/AiDisclosure.jsx` | Overlay badge (AI GENERATED / REAL) |
| `frontend/src/components/ProvenanceManifest.jsx` | Provenance JSON download |
| `frontend/src/services/deepfakeApi.js` | `analyzeImage` / `analyzeAudio` fetch wrappers |

## Security Notes

- The Python microservice must NOT be exposed directly to untrusted networks — it has no auth and accepts arbitrary file uploads.
- `ANTHROPIC_API_KEY` is loaded from `ai-microservice/.env` which is gitignored. Never commit it.
- `backend/uploads/` is a runtime directory — gitignored. Never commit test media.
- `backend/bin/` and `backend/obj/` were accidentally committed in an earlier commit. Run `git rm --cached -r backend/bin backend/obj` to untrack them.
