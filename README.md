# EU Deepfake Toolkit

A synthetic media verification toolkit built for compliance with the **EU AI Act** (Regulation 2024/1689). Detects AI-generated images, audio, and video using a multi-model ensemble, a C# routing gateway, and a React verification portal.

> **Academic context** — Master's thesis project, July 2026.

---

## What it does

Upload an image, audio clip, or video and receive a forensic verdict:

- **Is it synthetic?** — binary verdict with confidence score
- **Why?** — natural-language forensic explanation from the ensemble or Claude
- **Provenance manifest** — downloadable JSON for audit trails (EU AI Act Art. 50)

---

## Architecture

```
User uploads file
      │
      ▼
React Frontend (localhost:5173)
      │  POST multipart/form-data
      ▼
C# Gateway (localhost:5262)  ──── MIME routing + heuristic overrides
      │
      ├─► /analyze          → image pipeline
      ├─► /analyze-audio    → audio pipeline
      └─► /analyze-video    → video pipeline
      │
      ▼
Python AI Microservice (localhost:8000)
      │
      ├─ Image  : 5-model HuggingFace ensemble + InternVL2 reasoning
      │           → Claude escalation on disagreement / gray zone
      ├─ Audio  : Spectrogram classifier
      │           → Claude escalation if confidence < 72 %
      └─ Video  : 1 frame/30s → ensemble per frame → blend with Claude (50/50)
      │
      ▼
Verdict: { is_synthetic, confidence, explanation, pipeline, timestamp }
```

---

## Models

### Visual ensemble (5 experts, weighted)

| Model | HuggingFace ID | Weight | Focus |
|---|---|---|---|
| Face Expert | `prithivMLmods/Deep-Fake-Detector-v2-Model` | 0.15 | Facial deepfakes |
| General Expert | `umm-maybe/AI-image-detector` | 0.25 | Broad AI detection |
| Diffusion Expert | `dima806/ai_vs_human_generated_image_detection` | 0.20 | Diffusion fingerprints |
| Meta Expert | `dima806/deepfake_vs_real_image_detection` | 0.25 | Real vs synthetic |
| Faceswap Expert | `Wvolf/ViT_Deepfake_Detection` | 0.15 | Face swaps |

### Visual reasoning
- `OpenGVLab/InternVL2-2B` — multimodal model, produces forensic natural-language analysis

### Audio
- `mo-thecreator/deepfake-audio-detection` — spectrogram-based TTS / voice-clone detection

### Claude fallback
- `claude-haiku-4-5-20251001` — escalated when ensemble experts disagree (`model_disagreement > 0.25`), score is in the gray zone (`0.10–0.45`), or audio confidence < 72 %

---

## Verdict thresholds

| Signal | Threshold | Effect |
|---|---|---|
| `weighted_fake_score` | > 0.45 | `is_synthetic = true` (image/video) |
| `audio confidence` | > 0.55 | `is_synthetic = true` |
| `model_disagreement` | > 0.25 | Escalate to Claude |
| Gray zone score | 0.10 – 0.45 | Escalate to Claude |
| `audio model_confidence` | < 0.72 | Escalate to Claude |

---

## C# heuristic overrides

Applied in the gateway after computing `weighted_fake_score`, in priority order:

1. **Computational Photography Exception** — facial smoothing from real cameras deflates score
2. **Digital Spoofing** — `scoreGeneral > 0.75` → override to `scoreGeneral`
3. **Critical Facial Manipulation** — `scoreFace > 0.85 && scoreDiffusion > 0.05` → `= scoreFace`
4. **Multi-Signal Consensus** — `face×0.45 + general×0.35 + diffusion×0.20`
5. **Generational Evasion** — `face×0.60 + general×0.40`
6. **Ultra-Stealth AI** — `min(scoreFace × 1.8, 1.0)`

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS |
| Gateway | ASP.NET Core 10 (C#) |
| AI Microservice | Python 3.10+, FastAPI, HuggingFace Transformers |
| LLM fallback | Anthropic Claude (via API) |

---

## Getting started

### Prerequisites

- .NET 10 SDK
- Python 3.10+ with pip
- Node.js 18+ with npm
- Anthropic API key

### 1. Python AI Microservice

```bash
cd ai-microservice
python -m venv .venv
.venv\Scripts\activate        # Windows
# source .venv/bin/activate   # macOS/Linux
pip install -U pip
pip install -r requirements.txt
```

Create `ai-microservice/.env`:
```
ANTHROPIC_API_KEY=sk-ant-api03-...
```

```bash
python main.py
# http://127.0.0.1:8000
# Note: model loading takes ~60s on CPU
```

### 2. C# Gateway

```powershell
cd backend
dotnet run
# http://localhost:5262
```

### 3. React Frontend

```bash
cd frontend
npm install
npm run dev
# http://localhost:5173
```

---

## Environment variables

| Variable | Service | Description |
|---|---|---|
| `ANTHROPIC_API_KEY` | `ai-microservice/.env` | **Required.** Claude API key |
| `VITE_API_URL` | `frontend/.env` | Override microservice URL (default: `http://localhost:8000`) |
| `ASPNETCORE_URLS` | backend env | Override gateway address |

---

## Project structure

```
eu-deepfake-toolkit/
├── ai-microservice/
│   ├── main.py              # FastAPI app — /analyze, /analyze-audio, /analyze-video
│   ├── claude_analyzer.py   # Claude vision wrapper with structured JSON output
│   ├── requirements.txt
│   └── .env.example
├── backend/
│   ├── Controllers/
│   │   └── VerificationController.cs   # Routing, overrides, verdict manifest
│   ├── Program.cs                      # ASP.NET bootstrap + CORS
│   ├── appsettings.json
│   ├── backend.csproj
│   └── ffmpeg.exe                      # Required for video frame extraction
└── frontend/
    └── src/
        ├── App.jsx                          # Verification Portal (3 tabs)
        ├── components/AiDisclosure.jsx      # AI/REAL badge overlay
        ├── components/ProvenanceManifest.jsx # JSON manifest download
        └── services/deepfakeApi.js          # API fetch wrappers
```

---

## Known limitations

- **CPU-only** — image analysis: ~10–30 s; video: several minutes. GPU would require CUDA + `device=0`.
- **Transformers version lock** — `transformers==4.44.2` must be pinned; ≥4.46 breaks InternVL2.
- **Modern diffusion evasion** — SDXL/Flux models can suppress spectral fingerprints; the generational evasion override partially compensates.
- **Audio scope** — classifier trained primarily on TTS/voice cloning; adversarially crafted audio may evade detection.
- **Probabilistic verdict** — `is_synthetic` is a heuristic, not legal proof. Always use `explanation` for human review per EU AI Act transparency requirements.
- **50 MB upload limit** — enforced client-side.

---

## EU AI Act relevance

This toolkit addresses obligations under **Chapter V, Article 50** (Transparency for certain AI systems):

- Providers of AI systems that generate synthetic content **must mark it as artificially generated**.
- This tool enables the detection side of that obligation — forensic verification for auditors, journalists, and compliance teams.

---

## License

MIT — see `LICENSE` for details.

---

## Author

Hayk Baroyan — Senior Front-End Engineer & Master's candidate, 2026.
