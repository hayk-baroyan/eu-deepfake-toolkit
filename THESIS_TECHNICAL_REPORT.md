# Technical Report: EU Deepfake Toolkit
## Source Material for Master's Thesis
*Generated from full codebase analysis — 2026-05-23*

---

## 1. SYSTEM OVERVIEW

### What the System Does

The EU Deepfake Toolkit is a multimodal synthetic media detection system that classifies uploaded files (images, audio recordings, and video) as either AI-generated or authentic. It integrates five specialised computer vision models, one audio classifier, one vision-language reasoning model, and the Anthropic Claude API into a three-tier web application accessible through a browser interface.

The system accepts a media file from a user, routes it through a Python AI microservice that runs ensemble inference, applies domain-specific heuristic override rules in a C# gateway, and returns a structured verdict (`is_synthetic`, `confidence`, `explanation`) along with a machine-readable provenance manifest.

### The Problem It Solves

The rapid improvement in generative AI—particularly text-to-image diffusion models, voice cloning systems, and video deepfake tools—has made synthetic media indistinguishable from authentic content at casual inspection. This creates harms across several domains: disinformation campaigns, identity fraud, non-consensual intimate imagery, and manipulation of public discourse. Single-model classifiers have consistently failed to generalise across the diversity of modern AI generation techniques. This toolkit investigates whether an ensemble of specialised models, combined with a vision-language model (VLM) as an uncertainty-aware fallback, can produce more robust and interpretable verdicts than any single classifier.

### EU AI Act Compliance Angle

The European Union Artificial Intelligence Act (Regulation 2024/1689) imposes transparency obligations on AI systems. Specifically:

- **Article 50(2)**: AI-generated audio, video, and image content must be labelled as synthetic.
- **Article 13**: High-risk AI systems must provide documentation sufficient for human oversight.
- **Article 52(3)**: Deepfake content must be disclosed to affected persons.

This toolkit implements a demonstrator-level compliance framework: an AI/REAL disclosure badge (Article 50), a downloadable JSON provenance manifest with pipeline metadata and timestamps (Article 13), and an explainability field that supports human-in-the-loop review. It is explicitly positioned as a research prototype rather than a production-grade compliant system.

### Target Use Case

The primary target is a content moderation workflow in which a human reviewer uploads suspicious media and receives a machine-assisted first-pass verdict with supporting forensic reasoning. Secondary use cases include journalistic verification workflows and academic research into detection methodology.

---

## 2. TECH STACK

### Frontend

| Item | Detail |
|---|---|
| Framework | React 19.2.4 |
| Build tool | Vite 8.0.1 |
| Styling | Tailwind CSS 4.2.2 (via `@tailwindcss/vite` plugin) |
| Language | JavaScript (JSX), ES modules |
| React plugin | `@vitejs/plugin-react` 6.0.1 (uses Babel/Oxc) |
| HTTP client | Native browser `fetch` API |
| State management | React built-in `useState` / `useRef` only |
| No external UI library | All components are hand-written in Tailwind |
| Dev server port | 5173 (Vite default) |

The frontend is a single-page application with no routing library. The entire interface is contained in `App.jsx` with two utility components (`AiDisclosure.jsx`, `ProvenanceManifest.jsx`) and a service layer (`services/deepfakeApi.js`).

### Backend Gateway (C#)

| Item | Detail |
|---|---|
| Language | C# 13 |
| Framework | ASP.NET Core 10 Web API |
| Target framework | `net10.0` |
| Key packages | `Microsoft.AspNetCore.OpenApi` 10.0.3, `Swashbuckle.AspNetCore` 10.1.7 |
| API documentation | Swagger UI (enabled in Development environment) |
| Listening port | 5262 (configured in `Properties/launchSettings.json`) |
| CORS | Allows `http://localhost:5173` only |
| HTTP client | `System.Net.Http.HttpClient` with 10-minute timeout |
| Role | Media routing, heuristic fusion, rule-based override application, response normalisation |

The gateway writes every uploaded file to a local `uploads/` directory before forwarding. This is intentional for potential future C2PA extraction via `c2patool.exe` (present in the backend directory but not yet integrated).

### AI Microservice (Python)

| Item | Detail |
|---|---|
| Language | Python 3.10+ |
| Framework | FastAPI (async) |
| ASGI server | Uvicorn |
| ML framework | PyTorch (CPU mode, `device=-1` / `device_map={"": "cpu"}`) |
| HuggingFace library | `transformers` (pinned to 4.44.2 — see §7) |
| Image processing | Pillow, `torchvision.transforms` |
| Audio processing | `librosa`, `matplotlib` (spectrogram generation) |
| Video processing | `opencv-python` |
| Claude client | `anthropic` Python SDK |
| Environment | `python-dotenv` for `.env` loading |
| Listening port | 8000 (Uvicorn default) |
| Startup time | ~60–90 seconds on CPU (model loading) |

### External APIs

| API | Model | Purpose |
|---|---|---|
| Anthropic Claude | `claude-haiku-4-5-20251001` | Fallback vision analysis when ensemble is uncertain |

Claude Haiku is selected for its vision capability, structured JSON output reliability, and low inference cost relative to larger Claude models.

---

## 3. SYSTEM ARCHITECTURE

### End-to-End Flow

```
┌─────────────────────────────────────────────────────┐
│              React Frontend  (localhost:5173)         │
│  - Three-tab UI: Image | Audio | Video               │
│  - aspect-video media viewer with live preview       │
│  - POST multipart/form-data on file select           │
└───────────────────┬─────────────────────────────────┘
                    │ multipart/form-data
                    │ Image/Audio → POST /api/verification/upload
                    │ Video       → POST /api/verification/upload
                    ▼
┌─────────────────────────────────────────────────────┐
│         C# ASP.NET Gateway  (localhost:5262)         │
│  VerificationController.POST /api/verification/upload│
│                                                      │
│  1. Write file to uploads/                           │
│  2. Detect media type (MIME + extension heuristic)   │
│  3. Route to Python endpoint:                        │
│     image → POST http://127.0.0.1:8000/analyze       │
│     audio → POST http://127.0.0.1:8000/analyze-audio │
│     video → POST http://127.0.0.1:8000/analyze-video │
│  4. Parse Python JSON response                       │
│  5. Apply rule-based score overrides                 │
│  6. Return normalised manifest                       │
└───────────────────┬─────────────────────────────────┘
                    │ multipart/form-data (re-forwarded)
                    ▼
┌─────────────────────────────────────────────────────┐
│         Python FastAPI  (localhost:8000)             │
│                                                      │
│  /analyze  ──────────────────────────────────┐       │
│  5 HF expert pipelines (parallel, same proc) │       │
│  + InternVL2-2B visual reasoning             │       │
│  → weighted ensemble score                  │       │
│  → if disagreement > 0.25                   │       │
│    OR gray zone (0.10 < score < 0.45)        │       │
│    → Claude vision API                       │       │
│                                              │       │
│  /analyze-audio ─────────────────────────────┤       │
│  Spectrogram classifier                      │       │
│  → if model_confidence < 0.72               │       │
│    → mel spectrogram → Claude vision API     │       │
│                                              │       │
│  /analyze-video ─────────────────────────────┘       │
│  OpenCV frame extraction (1/30 frames)               │
│  → per-frame: same 5 experts                         │
│  → avg fake score across frames                      │
│  → if any frame escalated: Claude vote blend         │
└───────────────────┬─────────────────────────────────┘
                    │ anthropic SDK (HTTPS)
                    ▼
┌─────────────────────────────────────────────────────┐
│       Anthropic Claude API                           │
│  Model: claude-haiku-4-5-20251001                    │
│  Input:  base64 image or mel spectrogram JPEG        │
│  Output: { verdict, confidence, reasoning,           │
│            indicators }  (structured JSON)           │
└─────────────────────────────────────────────────────┘
```

### Inter-Service Communication

All communication uses HTTP/1.1 `multipart/form-data` with the `file` field name. The gateway re-encodes the uploaded bytes into a new `MultipartFormDataContent` before forwarding; it does not stream. The Python service returns `application/json`.

**Response shapes:**

`/analyze` response:
```json
{
  "expert_face":      [{"label": "...", "score": 0.0}],
  "expert_general":   [...],
  "expert_diffusion": [...],
  "expert_meta":      [...],
  "expert_faceswap":  [...],
  "ai_reasoning":     "InternVL2 free-text explanation",
  "weighted_fake_score": 0.0,
  "source":           "claude_fallback",   // only if escalated
  "verdict":          "AI_GENERATED",      // only if escalated
  "confidence":       0.0,                 // only if escalated
  "reasoning":        "...",               // only if escalated
  "indicators":       ["..."]              // only if escalated
}
```

`/analyze-audio` response (non-escalated):
```json
{ "label": "fake", "score": 0.97 }
```

`/analyze-video` response:
```json
{
  "weighted_fake_score": 0.69,
  "verdict": "AI_GENERATED",
  "confidence": 0.69,
  "frames_analyzed": 12,
  "frames_escalated": 3,
  "source": "claude_fallback",
  "reasoning": "...",
  "indicators": ["..."]
}
```

Gateway normalised manifest (always):
```json
{
  "is_synthetic": true,
  "confidence": 0.6900,
  "explanation": "**[VIDEO FORENSICS DETECTED SYNTHETIC CONTENT]**\n...",
  "pipeline": "Video-Frame-Ensemble",
  "timestamp": "2026-05-23T12:00:00Z"
}
```

### Routing Logic

The C# gateway detects media type using two signals in combination:

```csharp
bool isAudio = mimeType.StartsWith("audio/")
            || extension == ".mp3"
            || extension == ".wav"
            || extension == ".m4a";
bool isVideo = mimeType.StartsWith("video/")
            || extension == ".mp4";
// everything else → image
```

### Escalation Logic

**Image escalation** — two independent triggers (OR logic):
1. `model_disagreement > 0.25` where `model_disagreement = max(5 scores) − min(5 scores)`
2. Gray zone: `0.10 < weighted_fake_score < 0.45`

When escalated, the base ensemble response is merged with Claude's structured output. Claude's `verdict`, `confidence`, `reasoning`, and `indicators` fields are added to the response; the gateway preferentially uses Claude's verdict for the final explanation but retains the Python-computed `weighted_fake_score` as the primary numeric signal.

**Audio escalation** — single trigger:
- `model_confidence < 0.72` (where `model_confidence` is the softmax probability for the predicted class)
- When escalated: the mel spectrogram is rendered as a JPEG and sent to Claude vision

**Video escalation** — per-frame:
- Same two triggers as image, evaluated independently per frame
- `frames_escalated` counts how many frames triggered Claude
- Final score blend: if any frame was escalated and `last_claude_result` is available:
  - `AI_GENERATED` verdict: `avg = (avg * 0.5) + (claude_confidence * 0.5)`
  - `REAL` verdict: `avg = (avg * 0.5) + ((1 − claude_confidence) * 0.5)`
  - `UNCERTAIN`: no blending, keep ensemble average

---

## 4. AI MODELS USED

### Visual Expert 1 — Face Expert

| Attribute | Value |
|---|---|
| HuggingFace ID | `prithivMLmods/Deep-Fake-Detector-v2-Model` |
| Architecture | [NEEDS CLARIFICATION — likely EfficientNet or ViT variant] |
| Task | Face deepfake detection |
| Input | PIL Image (RGB) |
| Output labels | Includes "fake" or "real" variants |
| Ensemble weight | **0.15** |
| Strengths | Trained specifically on facial manipulation datasets |
| Weaknesses | High false-positive rate on cosmetically processed real photos; misidentifies professional photography with retouching as synthetic |

### Visual Expert 2 — General AI Image Detector

| Attribute | Value |
|---|---|
| HuggingFace ID | `umm-maybe/AI-image-detector` |
| Architecture | [NEEDS CLARIFICATION] |
| Task | General AI-generated image vs. real photograph |
| Input | PIL Image (RGB) |
| Output labels | AI-generated / real |
| Ensemble weight | **0.25** |
| Strengths | Broad coverage of AI generation artefacts (GAN patterns, diffusion noise); most reliable single model in testing |
| Weaknesses | Frequently triggered by screenshots and digital-origin images (screen recordings, UI screenshots); flags any digital image with low sensor noise |

### Visual Expert 3 — Diffusion Fingerprint Expert

| Attribute | Value |
|---|---|
| HuggingFace ID | `dima806/ai_vs_human_generated_image_detection` |
| Architecture | [NEEDS CLARIFICATION — likely SigLIP or ViT fine-tune] |
| Task | Diffusion model output detection |
| Input | PIL Image (RGB) |
| Output labels | ai, human |
| Ensemble weight | **0.20** |
| Strengths | Sensitive to spectral noise patterns characteristic of early-generation diffusion models (Stable Diffusion 1.x / 2.x) |
| Weaknesses | Severely underperforms on modern diffusion outputs (SDXL, Flux, Midjourney v6) which have been engineered to suppress spectral artefacts; near-zero scores on current-generation AI images |

### Visual Expert 4 — Meta Deepfake Detector

| Attribute | Value |
|---|---|
| HuggingFace ID | `dima806/deepfake_vs_real_image_detection` |
| Architecture | [NEEDS CLARIFICATION] |
| Task | Deepfake vs. real image (broader than face-only) |
| Input | PIL Image (RGB) |
| Output labels | deepfake, real |
| Ensemble weight | **0.25** |
| Strengths | General-purpose deepfake detection; captures manipulation artefacts beyond facial regions |
| Weaknesses | Training data age unknown; likely predates 2024-era generation models |

### Visual Expert 5 — Face Swap Specialist

| Attribute | Value |
|---|---|
| HuggingFace ID | `Wvolf/ViT_Deepfake_Detection` |
| Architecture | Vision Transformer (ViT) |
| Task | Face swap detection |
| Input | PIL Image (RGB) |
| Output labels | [NEEDS CLARIFICATION — "label_1" pattern suggests binary classification] |
| Ensemble weight | **0.15** |
| Strengths | ViT architecture captures global facial geometry inconsistencies introduced by swap boundaries |
| Weaknesses | Out-of-distribution for high-quality professional GAN face swaps or cinematography-grade deepfakes; missed Marvel footage test case entirely |

### Visual Reasoning Model — InternVL2-2B

| Attribute | Value |
|---|---|
| HuggingFace ID | `OpenGVLab/InternVL2-2B` |
| Architecture | Vision-Language Model (VLM), 2 billion parameters |
| Task | Open-ended visual forensic reasoning |
| Input | Preprocessed tensor (448×448, BICUBIC, ImageNet normalised) + text prompt |
| Output | Free-text forensic explanation |
| Ensemble weight | Not numeric — produces `ai_reasoning` text field only |
| Runtime | CPU-only, `torch.float32`, `low_cpu_mem_usage=True` |
| Prompt strategy | Chain-of-thought with explicit criteria: look for "plastic skin", symmetry, background distortion |
| Strengths | Produces human-readable explanations; can identify specific artefacts a binary classifier cannot articulate |
| Weaknesses | Reasoning is based on photographic quality heuristics, not cryptographic or spectral forensics; susceptible to high-quality AI images that mimic real photographic imperfections |

### Audio Classifier

| Attribute | Value |
|---|---|
| HuggingFace ID | `mo-thecreator/deepfake-audio-detection` |
| Architecture | `AutoModelForAudioClassification` (likely wav2vec2 or HuBERT fine-tune) |
| Task | Deepfake / voice cloning vs. authentic speech |
| Input | Waveform resampled to model's `sampling_rate` via librosa |
| Output labels | `FAKE` / `REAL` (lowercased by Python: `fake`/`real`) |
| Escalation threshold | Model confidence < 0.72 |
| Replacement | This model replaced the original `MelodyMachine/MelodyMachine-V2-deepfake-audio-detection` which exhibited poor calibration (see §7) |
| Startup diagnostic | `id2label` is printed on boot for verification |
| Strengths | Handles MP3/WAV/M4A inputs via librosa resampling |
| Weaknesses | Trained primarily on single-speaker speech; may underperform on music, multi-speaker recordings, or non-English content; audio in uploaded tests included real music files (Bob Marley, royalty-free tracks) |

### Claude Fallback — `claude-haiku-4-5-20251001`

| Attribute | Value |
|---|---|
| Provider | Anthropic |
| Model | `claude-haiku-4-5-20251001` |
| Role | Escalation fallback (not primary detector) |
| Input for images | base64-encoded original image bytes with magic-byte MIME detection |
| Input for audio | base64-encoded mel spectrogram rendered as JPEG |
| Output | Structured JSON: `{verdict, confidence, reasoning, indicators}` |
| Invocation pattern | Synchronous SDK call wrapped in `asyncio.to_thread` to avoid blocking FastAPI |
| Authentication | `ANTHROPIC_API_KEY` loaded from `.env` via `python-dotenv` |

---

## 5. DETECTION PIPELINE LOGIC

### 5.1 Image Pipeline

#### Step 1 — Parallel Expert Inference

Five HuggingFace `pipeline("image-classification")` instances are loaded at startup and called sequentially (not truly parallel — they share the same Python process on a single CPU thread):

```python
res_a = expert_face(image)
res_b = expert_general(image)
res_c = expert_diffusion(image)
res_d = expert_meta(image)
res_e = expert_faceswap(image)
```

#### Step 2 — Score Extraction

Each model returns a list of `{label, score}` objects. The `extract_fake_score()` function scans labels for synthetic-indicating keywords:

```python
if ('fake' in label) or ('synthetic' in label) or ('ai' in label) \
   or ('artificial' in label) or label == 'label_1':
    return score
```

This heuristic is fragile and model-specific. The `label_1` pattern handles models that use numeric label conventions. If no matching label is found, the score defaults to `0.0` (i.e., the model is treated as "says REAL").

#### Step 3 — Weighted Ensemble

```
weighted_fake_score = (score_face     × 0.15)
                    + (score_general  × 0.25)
                    + (score_diffusion× 0.20)
                    + (score_meta     × 0.25)
                    + (score_faceswap × 0.15)
```

Weights sum to 1.00. The highest weights (0.25 each) are assigned to the general and meta experts, which demonstrated the most reliable broad-spectrum performance in testing. Face and faceswap experts receive lower weights (0.15 each) due to their narrow specialisation and higher false-positive rates.

#### Step 4 — Ensemble Confidence and Disagreement

```
ensemble_confidence = |weighted_fake_score − 0.5| × 2
```

This maps the score to [0, 1] where 0 = maximally uncertain (score at 0.5), 1 = maximally certain (score at 0 or 1).

```
model_disagreement = max(score_face, score_general, score_diffusion,
                         score_meta, score_faceswap)
                   − min(score_face, score_general, score_diffusion,
                         score_meta, score_faceswap)
```

#### Step 5 — Escalation Decision

Claude is called if either condition is met:
- `model_disagreement > 0.25` (experts disagree by more than 25 percentage points)
- `0.10 < weighted_fake_score < 0.45` (gray zone: too high to be confident REAL, too low to be confident AI)

The lower bound of the gray zone (0.10) prevents escalating on clearly authentic content where all models return near-zero. The upper bound (0.45) is set just below the synthetic verdict threshold (0.45) to catch scores that approach but don't reach the threshold.

#### Step 6 — InternVL2 Reasoning (Always)

The VLM reasoning runs for every image regardless of escalation:

```python
soft_prompt = (
    "<image>\nAct as a digital forensic expert analyzing for AI generation. "
    "Evaluate physical realism. CAUTION: Modern AI often creates 'hyper-realism'—skin that is too smooth, "
    "perfectly symmetrical features without pores or blemishes, or overly perfect lighting. "
    "If you see natural imperfections, conclude 'NO'. "
    "If you observe unnatural perfection (plastic skin) OR logical errors (warped background), conclude 'YES'. "
    "Explain your reasoning based on these criteria."
)
output = model.chat(tokenizer, pixel_values, soft_prompt, dict(max_new_tokens=200))
```

The output is returned in `ai_reasoning` field and is used for human-readable explanation when Claude does not escalate.

#### Step 7 — C# Rule-Based Overrides (Applied by Gateway)

After receiving the Python response, the C# gateway applies six override rules in priority order. These encode domain knowledge about known failure modes:

**Rule 1 — Computational Photography Exception**
```
if scoreFace > 0.50 AND scoreGeneral ≤ 0.03 AND scoreDiffusion ≤ 0.02:
    finalScore = (scoreFace × 0.10) + (scoreGeneral × 0.45) + (scoreDiffusion × 0.45)
    prefix: "SYSTEM EXCEPTION: Computational Photography Detected"
```
*Rationale*: The face expert flags heavily processed real photography (portrait mode, professional retouching) but the general and diffusion experts confirm authentic camera physics. The face score is dramatically deflated.

**Rule 2 — Digital Spoofing / Screen Recording**
```
if scoreGeneral > 0.75:
    finalScore = scoreGeneral
    prefix: "SYSTEM OVERRIDE: High probability of Digital Spoofing or Screen Recording"
```
*Rationale*: When the general AI detector fires with high confidence, it strongly predicts a digitally-originated image (screenshot, UI recording), which warrants high certainty regardless of other experts.

**Rule 3 — Critical Facial Manipulation**
```
if scoreFace > 0.85 AND scoreDiffusion > 0.05:
    finalScore = scoreFace
    prefix: "SYSTEM OVERRIDE: Critical synthetic facial manipulation detected"
```
*Rationale*: When the face expert is at very high confidence AND the diffusion expert confirms even a small synthetic signal, the face expert score is used directly. Both signals reinforce the same conclusion.

**Rule 4 — Multi-Signal Consensus**
```
if scoreFace > 0.25 AND scoreGeneral > 0.20 AND scoreDiffusion > 0.05:
    finalScore = (scoreFace × 0.45) + (scoreGeneral × 0.35) + (scoreDiffusion × 0.20)
    prefix: "SYSTEM OVERRIDE: Multi-Signal Consensus"
```
*Rationale*: When all three primary signals are suspicious at moderate levels, the face expert is given dominant weight since the multi-signal pattern suggests genuine manipulation rather than a single model's false positive.

**Rule 5 — Generational Evasion**
```
if scoreFace > 0.30 AND scoreGeneral > 0.15 AND scoreDiffusion < 0.15:
    finalScore = (scoreFace × 0.60) + (scoreGeneral × 0.40)
    prefix: "SYSTEM OVERRIDE: Generational Evasion Detected"
```
*Rationale*: Modern diffusion models suppress the spectral noise patterns that Rule 3's diffusion expert detects. When face and general experts agree but the diffusion expert is silent, the system infers that evasion techniques are being used and excludes the diffusion signal.

**Rule 6 — Ultra-Stealth AI**
```
if scoreFace > 0.25 AND 0.04 ≤ scoreGeneral < 0.20 AND scoreDiffusion < 0.15:
    finalScore = min(scoreFace × 1.8, 1.0)
    prefix: "SYSTEM OVERRIDE: Ultra-Stealth AI Detected"
```
*Rationale*: Mild facial anomalies with a suppressed general and diffusion signature suggests a sophisticated attack designed to stay below detection thresholds. The face score is amplified (×1.8, capped at 1.0) as the primary remaining signal.

**Verdict threshold**: `is_synthetic = finalConfidenceScore > 0.45`

Note: The override rules only evaluate `scoreFace`, `scoreGeneral`, and `scoreDiffusion`. The `scoreMeta` and `scoreFaceswap` values from the fifth expert are not explicitly used in any override condition — they contribute only through the Python-computed `weighted_fake_score`.

### 5.2 Audio Pipeline

```
1. Save uploaded audio to temp file
2. librosa.load(temp_path, sr=audio_extractor.sampling_rate)
   → resamples to model's expected sample rate
3. audio_extractor(waveform, ...) → input tensors
4. audio_model(**inputs).logits → logits
5. softmax(logits) → probabilities
6. predicted_class = argmax(logits)
7. score = probabilities[predicted_class]
8. if score < 0.72:
   → generate mel spectrogram (librosa.feature.melspectrogram, n_mels=128)
   → render as JPEG via matplotlib
   → send to Claude vision API
9. return { label: predicted_label.lower(), score }
```

The audio model's `id2label` dictionary maps class indices to `FAKE`/`REAL` strings. The C# gateway interprets the label via `Contains("fake")`. If the label is "fake" and score > 0.55 → `is_synthetic = true`. The `finalConfidenceScore` for audio is computed as:
```
isFakeLabel ? audioScore : (1.0 - audioScore)
```

This ensures the score always represents probability of being synthetic regardless of which class was predicted.

### 5.3 Video Pipeline

```
1. Save uploaded MP4 to temp file
2. OpenCV: cap = cv2.VideoCapture(temp_path)
   Extract 1 frame every 30 frames
   → at 30fps source, this yields 1 frame/second
3. For each saved frame:
   a. Load as PIL Image
   b. Run all 5 expert classifiers (same weights as /analyze)
   c. Compute weighted_fake_score per frame
   d. Compute disagreement across 5 experts
   e. If disagreement > 0.25 OR gray zone: escalate to Claude
      → encode frame as base64, call analyze_with_claude()
      → store last_claude_result
4. avg_fake_score = mean(all per-frame weighted_fake_scores)
5. If any frames escalated and last_claude_result is not None:
   if claude_verdict == "AI_GENERATED":
       avg_fake_score = (avg × 0.5) + (claude_confidence × 0.5)
   elif claude_verdict == "REAL":
       avg_fake_score = (avg × 0.5) + ((1 - claude_confidence) × 0.5)
   # UNCERTAIN: no blending
6. verdict = "AI_GENERATED" if avg_fake_score > 0.45 else "REAL"
7. confidence = avg_fake_score if > 0.5 else (1 - avg_fake_score)
```

**Note on C# video handling**: The C# gateway does NOT apply override rules for video. It uses the Python `weighted_fake_score` directly: `is_synthetic = videoFakeScore > 0.45`. InternVL2 is also NOT called per frame — only the 5 classifiers and Claude (when escalated).

---

## 6. CLAUDE API INTEGRATION

### Role in the System

Claude is not the primary detector. It is an uncertainty-aware fallback invoked only when the ensemble of smaller specialised models is ambiguous. This design reflects a deliberate cost/accuracy trade-off: Claude Haiku incurs API call costs and network latency (~1–3 seconds), which are acceptable for uncertain cases but wasteful if applied universally.

### Trigger Conditions

Claude is called when:
- Image experts disagree by more than 25 percentage points (`model_disagreement > 0.25`)
- Image score falls in the gray zone (`0.10 < weighted_fake_score < 0.45`)
- Audio model confidence is below 72%
- Per-frame video analysis triggers the above image conditions

### What Claude Receives

**For images and video frames**: The raw uploaded bytes are base64-encoded and the MIME type is detected via magic bytes (not file extension) using `detect_media_type()`:
```python
if data[:8] == b'\x89PNG\r\n\x1a\n': return "image/png"
if data[:2] == b'\xff\xd8':          return "image/jpeg"
if data[:4] == b'RIFF' and data[8:12] == b'WEBP': return "image/webp"
if data[:6] in (b'GIF87a', b'GIF89a'): return "image/gif"
```

**For audio**: A mel spectrogram (128 mel bands, full duration) is rendered as a grayscale JPEG via matplotlib and sent as an image.

### System Prompt

```
You are an expert deepfake detection system.
Analyze the provided image and determine if it is AI-generated or a real photograph.
Respond ONLY in this JSON format, no preamble:
{
  "verdict": "AI_GENERATED" | "REAL" | "UNCERTAIN",
  "confidence": 0.0-1.0,
  "reasoning": "brief explanation of key artifacts or indicators",
  "indicators": ["list", "of", "specific", "visual", "cues"]
}
```

### Response Parsing

The response text is scanned with `re.search(r"\{(?:.*)\}", raw_text, re.S)` to extract the JSON substring, then parsed with `json.loads()`. On parse failure or empty response, a safe fallback `{"verdict": "UNCERTAIN", "confidence": 0.0, ...}` is returned without raising an exception.

### Merge Strategy (Images)

When Claude runs, its output fields are merged into the base ensemble response dictionary. The Python weighted score is retained as the numeric anchor; Claude's verdict, confidence, reasoning, and indicators are added as supplementary fields. The C# gateway then checks `json.ContainsKey("verdict")` to determine whether to use Claude's explanation or the InternVL2 reasoning in the final `explanation` string.

The gateway does **not** override the numeric `confidence` with Claude's confidence — it uses `weighted_fake_score` as the primary numeric signal. Claude's verdict is used only for the text explanation.

### Cost Model

Claude Haiku is Anthropic's lowest-cost vision model. Pricing is per input/output token with vision images billed by pixel count (approximate). For a standard 1920×1080 image:
- Input tokens: approximately 1,500–2,500 tokens (image + prompt)
- Output tokens: approximately 100–150 tokens (JSON response)
- At Haiku rates: approximately $0.001–$0.003 per call [NEEDS CLARIFICATION — verify against current Anthropic pricing page as rates change]

For a typical video with 10 frames analysed and 3 escalated, the cost per video analysis would be approximately $0.003–$0.009.

### Observed Accuracy

- **Where Claude helped**: Gray-zone images where ensemble scores clustered near 0.25–0.40 and the models were divided; Claude's structured reasoning provided a tiebreaker with an articulable rationale.
- **Where Claude was not sufficient**: Claude exhibited the same limitation as the VLM (InternVL2): it reasons from perceived photographic quality rather than forensic artefacts. On current-generation AI images designed to look photographic, Claude described them as having "natural lighting and realistic skin texture" and returned `REAL` verdicts.
- **Audio spectrogram**: The mel spectrogram representation loses temporal phase information. Claude receiving a 2D frequency-time image cannot leverage acoustic features that the audio classifier can. This fallback is a best-effort measure, not a forensically sound alternative.

---

## 7. KNOWN LIMITATIONS & FAILURES

### 7.1 Modern Diffusion Model Outputs Not Detected

**What failed**: Images generated by SDXL, Midjourney v6, Flux, and similar 2024-era models consistently scored below the 0.45 verdict threshold. In at least one documented test case, an AI-generated face received a `REAL` verdict from the full ensemble.

**Why it failed**: The HuggingFace models in the ensemble were trained primarily on earlier-generation synthetic content (GANs, Stable Diffusion 1.x/2.x). These models learned to detect specific spectral noise signatures (GAN frequency peaks, diffusion model grid artefacts) that modern architectures have been engineered to suppress. The training distribution does not cover the test distribution.

**Test case**: A portrait image generated with a state-of-the-art text-to-image model. Expected: `AI_GENERATED`. Got: `REAL` (weighted score ≈ 0.12). All five experts returned near-zero fake probability. InternVL2 commented on "natural skin texture with visible pores" — the image had been specifically prompted to include such details.

**Potential fix**: Fine-tuning on a dataset that includes current-generation AI images (e.g., recent entries in GenImage, ArtiFact, or RAISE benchmarks). Frequency domain analysis (DCT artefact detection) may also catch artefacts invisible in pixel space.

---

### 7.2 Face Swap in Professional Footage Not Detected

**What failed**: A video clip featuring a face swap applied to Marvel Cinematic Universe footage was correctly identified by a human reviewer as AI-generated but was returned as `REAL` by the system.

**Why it failed**: Professional deepfake production on cinematic footage involves: (a) high-resolution source material that provides excellent texture statistics for the face swap model, (b) colour grading and post-production processing that masks compression artefacts, and (c) consistent lighting rigs that make the swapped face geometrically plausible. The ViT faceswap expert (`Wvolf/ViT_Deepfake_Detection`) and the four other classifiers are trained on web-scraped or forensic-database deepfakes, not cinematography-grade manipulations.

**Test case**: Marvel footage face swap. Expected: `AI_GENERATED`. Got: `REAL` (weighted score ≈ 0.08). All experts returned near-zero.

**Potential fix**: Training or fine-tuning on FaceForensics++ (FF++) and Celeb-DF datasets which contain higher-quality face swaps. Temporal consistency analysis (comparing face geometry across frames) would catch geometric inconsistencies not visible in single-frame analysis.

---

### 7.3 Claude and InternVL2 Reasoning from Quality, Not Forensic Artefacts

**What failed**: Both the VLM (InternVL2) and Claude as fallback reason about perceived photographic quality — skin smoothness, lighting naturalness, background coherence — rather than forensic signals such as spectral noise patterns, GAN frequency peaks, or boundary artefact analysis.

**Why it failed**: Neither model was trained specifically for deepfake forensics. They apply general visual quality assessment heuristics. A well-crafted AI image that mimics photographic imperfections defeats both. Conversely, a real photo with heavy post-processing (skin retouching, digital noise removal) may trigger a false "plastic/synthetic" conclusion.

**Example**: InternVL2 described an AI-generated celebrity portrait as: *"The image appears to show a real person with natural facial features including visible pores and subtle asymmetry."* Claude similarly returned `REAL` with `"confidence": 0.15`.

**Potential fix**: Replace or augment the VLM reasoning with a model fine-tuned specifically for forensic image analysis. Alternatively, provide Claude with the ensemble expert scores as context in the prompt ("five specialist models scored this image at 0.32 fake probability — please consider this when making your assessment") to ground its reasoning in quantitative signal.

---

### 7.4 Pretrained Models Not Fine-Tuned on Current-Generation AI Content

**What failed**: The generalisation gap between training distribution and test distribution is the most significant systemic limitation. All five visual experts were selected from HuggingFace Hub because they were available, free, and claimed to detect deepfakes. None were fine-tuned specifically for the test distribution.

**Why it failed**: The field of AI image generation evolves faster than public model repositories. The most recent models on HuggingFace with acceptable accuracy metrics were typically trained 12–24 months prior to this thesis. During that period, generative models underwent multiple architectural revisions that substantially changed their forensic signature.

**Potential fix**: Continuous retraining pipeline using newly identified AI-generated content. Domain adaptation from FF++ or DFDC datasets. Ensemble diversity should be maximised — currently experts 3 and 4 are both from the same author (`dima806`) and may share architectural decisions.

---

### 7.5 Audio Model Replaced Due to Poor Calibration

**What failed**: The original audio model `MelodyMachine/MelodyMachine-V2-deepfake-audio-detection` exhibited systematic miscalibration. Its confidence scores did not correspond to actual detection accuracy — the model would frequently return high-confidence predictions that were incorrect, or vice versa.

**Why it failed**: The original model's output probability distribution was not well-calibrated, meaning its softmax confidence was not a reliable proxy for posterior probability. This caused the escalation threshold (`confidence < 0.72`) to trigger unpredictably.

**Resolution**: Replaced with `mo-thecreator/deepfake-audio-detection`. The startup diagnostic `print(f"[Audio Model Labels]: {audio_model.config.id2label}")` was added to verify the replacement model's label schema on boot.

**Remaining concern**: The replacement model's calibration on the specific audio types tested (English speech, music, non-synthetic audio) has not been formally evaluated. The escalation threshold of 0.72 was chosen empirically during development.

---

### 7.6 Ensemble Confidence Aggregation Bug (Fixed)

**What failed (original bug)**: The original implementation computed `ensemble_confidence = weighted_fake_score`. This meant that when all five models unanimously agreed an image was real (returning near-zero fake probabilities, e.g., `weighted_fake_score ≈ 0.04`), the `ensemble_confidence` was also near-zero. The escalation condition `ensemble_confidence < THRESHOLD` then incorrectly fired, calling Claude on clearly authentic content that the entire ensemble was confident about.

**Why it was a problem**: Claude was being called approximately 80% of the time — not as an uncertainty fallback but as a primary detector — because the confidence signal was semantically inverted. A unanimous "real" verdict was being interpreted as "maximally uncertain."

**The fix**: `ensemble_confidence = abs(weighted_fake_score - 0.5) * 2`

This maps the score to distance from the decision boundary (0.5). A score of 0.04 → confidence = `|0.04 - 0.5| × 2 = 0.92` (92% confident it is real). A score of 0.5 → confidence = 0 (maximally uncertain). Claude escalation was then changed from confidence-based to disagreement-based (`model_disagreement > 0.25`).

---

### 7.7 transformers Version Lock

**Technical constraint**: The Python `transformers` library must be pinned to `4.44.2`. This is not documented in `requirements.txt` (which lists `transformers` without a version constraint) but is required for runtime stability.

**Why**: `SiglipForImageClassification` — required by some candidate HuggingFace models — was not supported in `transformers < 4.46`. However, `transformers ≥ 4.46` broke the InternVL2-2B model with `AttributeError: 'InternVLChatModel' object has no attribute 'all_tied_weights_keys'`. No version satisfies both requirements simultaneously. The resolution was to exclude SigLIP-based models from the candidate set and pin to 4.44.2.

**Impact**: This version pin prevents installing newer HuggingFace models that depend on recent transformers features. Future model additions must be vetted for 4.44.2 compatibility.

---

## 8. TEST RESULTS TABLE

The following test cases were documented during development. File names from the `backend/uploads/` directory (now cleared) have been used to reconstruct test sessions where specific results were not explicitly recorded.

| # | Media Type | Input Description | Expected | Got | Correct? | Notes |
|---|---|---|---|---|---|---|
| 1 | Image | AI-generated face (current-gen model) | AI_GENERATED | REAL (~0.12) | ❌ | All 5 experts near-zero; InternVL2 described "natural pores" |
| 2 | Audio | Real voice recording (human speech) | REAL | REAL | ✅ | High confidence |
| 3 | Audio | ElevenLabs TTS synthesis | AI_GENERATED | FAKE (high score) | ✅ | Model correctly flagged synthetic |
| 4 | Video | D-ID animated avatar | AI_GENERATED | AI_GENERATED (69% conf.) | ✅ | 3+ frames escalated to Claude; Claude confirmed |
| 5 | Video | Real personal family video (`VID_20200508_155112.mp4`) | REAL | REAL (19% fake score) | ✅ | Score well below 0.45 threshold |
| 6 | Video | Face swap applied to Marvel cinematic footage | AI_GENERATED | REAL (~0.08) | ❌ | All experts out-of-distribution; cinematography-grade swap |
| 7 | Audio | Bob Marley - Bad Boys (authentic music) | REAL | [NEEDS CLARIFICATION] | ? | Real music; model trained on speech, not music |
| 8 | Audio | asher-fulero-forest-lullabye.mp3 (royalty-free) | REAL | [NEEDS CLARIFICATION] | ? | Royalty-free instrumental |
| 9 | Audio | Blooming_on_the_Wall.mp3 | REAL | [NEEDS CLARIFICATION] | ? | Music file — edge case for voice-focused model |
| 10 | Image | Screenshot of UI (`Screenshot_111.png`) | REAL | Likely AI_GENERATED | ❌ (suspected) | General AI detector flags all digitally-originated images; Rule 2 (Digital Spoofing) override likely triggered |
| 11 | Image | Personal photo (`photo_2025-04-02_17-57-42.jpg`) | REAL | [NEEDS CLARIFICATION] | ? | Real photograph; test of false positive rate |
| 12 | Image | Downloaded image (`download.jpg`) | [UNKNOWN] | [NEEDS CLARIFICATION] | ? | Source/expected verdict unknown |
| 13 | Video | Screen recording (`Record_2026_05_23_15_33_11_471.mp4`) | REAL | [NEEDS CLARIFICATION] | ? | Screen recording — digital origin; expect high general score, possible false positive |
| 14 | Image | Social media photo (`96874112_...jpg`) | REAL | [NEEDS CLARIFICATION] | ? | Compressed social media photo; JPEG artefacts may confuse models |

*[NEEDS CLARIFICATION]: Exact verdict and score not recorded in conversation history. Re-run with logging enabled to obtain.*

---

## 9. EU AI ACT COMPLIANCE FEATURES

### Implemented Features

#### 9.1 AI Disclosure Badge (Article 50(2))

Implemented in `frontend/src/components/AiDisclosure.jsx`. When `complianceData.is_synthetic === true`, an overlay badge is rendered on the media viewer:

```
┌─────────────────────────────┐
│  AI  │  Generated Media     │  (red border)
└─────────────────────────────┘
```

When authentic:
```
┌─────────────────────────────┐
│ REAL │  Authentic Media     │  (green border)
└─────────────────────────────┘
```

The badge is positioned absolutely over the media content, fulfilling the "clearly visible" disclosure requirement. It is only rendered when a result exists (hidden during upload and analysis).

#### 9.2 Machine-Readable Provenance Manifest (Article 13)

Implemented in `frontend/src/components/ProvenanceManifest.jsx`. When a result is available, a download button allows the user to save the full verdict payload as a JSON file:

```json
{
  "is_synthetic": true,
  "confidence": 0.6900,
  "explanation": "**[VIDEO FORENSICS DETECTED SYNTHETIC CONTENT]**...",
  "pipeline": "Video-Frame-Ensemble",
  "timestamp": "2026-05-23T12:00:00Z"
}
```

The file is named `eu-provenance-manifest-{timestamp}.json`. This manifest provides the minimum traceability information required for human oversight: what decision was made, how confident the system was, which pipeline ran, and when.

#### 9.3 Explainability Field

The `explanation` field in the manifest includes:
- Pipeline identification string (e.g., "Video-Frame-Ensemble")
- Override rule annotations (e.g., "SYSTEM OVERRIDE: Generational Evasion Detected")
- InternVL2 reasoning or Claude forensic analysis text
- Frame counts for video

This supports the human review requirement: an auditor can understand *why* the system reached its conclusion.

#### 9.4 Verdict Threshold Transparency

The pipeline status panel in the frontend UI displays:
- Pipeline name: "Quad-Expert Ensemble"
- Verdict threshold: "45%"
- Claude Fallback status: "Active"

This makes the system's decision boundary visible to users.

### What Is Missing for Full Compliance

| Gap | EU AI Act Reference | Severity |
|---|---|---|
| No C2PA signature verification | Article 50 | High — no provenance chain validation |
| No audit log / persistent verdict record | Article 13, 17 | High — verdicts exist only in downloaded manifest |
| No human-in-the-loop review workflow | Article 14 | High — system returns verdict without mandatory human check |
| No model card or training data disclosure | Article 13(3) | Medium |
| No appeal mechanism for affected persons | Article 52(3) | Medium |
| Hardcoded localhost URLs (not production-ready) | Operational | Low |
| No input size/type validation beyond MIME | Safety | Low |
| No rate limiting or abuse protection | Operational | Low |

### Recommendations for Production Compliance

1. **Integrate C2PA**: Use `c2patool.exe` (already present) to validate embedded content credentials before running ML detection. Authentic C2PA-signed content should skip ML and return directly.
2. **Persistent audit log**: Write every verdict to an append-only database with input hash, verdict, confidence, pipeline version, and timestamp.
3. **Human review queue**: Route uncertain verdicts (`0.30 < confidence < 0.60`) to a human reviewer queue rather than returning a final verdict.
4. **Model versioning**: Tag each inference run with the exact model versions used. Model replacements change the verdict distribution and must be documented.
5. **Regular adversarial testing**: Maintain a test set of known AI-generated content from current-generation models, run monthly.

---

## 10. WHAT WOULD IMPROVE ACCURACY

### 10.1 Fine-Tuning on FaceForensics++ and Current-Generation Data

FaceForensics++ (FF++) is the standard academic benchmark for facial forgery detection. Fine-tuning `Wvolf/ViT_Deepfake_Detection` or a new ViT model on FF++ (HQ subset) plus a current-generation dataset (e.g., recent Midjourney/SDXL outputs manually labelled) would directly address the generalisation gap documented in §7.1 and §7.2.

### 10.2 Frequency Domain Analysis

Neither the ML models nor the heuristic rules currently operate in the frequency domain. Adding a DCT/FFT-based feature extractor that detects:
- GAN frequency peaks (checkerboard artefacts from upsampling)
- JPEG double-compression artefacts
- Diffusion model spectral fingerprints

...as a sixth "expert" would add a complementary signal source not captured by any current model.

### 10.3 Grounding Claude Prompts with Ensemble Context

Currently Claude receives only the raw image. Passing the ensemble scores as context would anchor its reasoning:

```
"Five specialist models scored this image at: Face=0.31, General=0.18,
Diffusion=0.04, Meta=0.27, Faceswap=0.08. The diffusion expert score
is notably low. Analyse this image with particular attention to whether
diffusion fingerprints may have been suppressed."
```

This transforms Claude from a naive vision assistant into a reasoning-over-evidence fallback.

### 10.4 Temporal Consistency for Video

The current video pipeline analyses frames independently. Adding cross-frame analysis:
- Face embedding consistency (ArcFace or FaceNet similarity between adjacent frames)
- Optical flow anomalies at face boundaries
- Flicker analysis in the face region

...would catch face swaps that are individually plausible but inconsistent over time.

### 10.5 Continuous Retraining Pipeline

Given the rate of advancement in generative models, a static ensemble will degrade in accuracy over months. A retraining pipeline should:
1. Collect newly identified AI-generated content (from detection failures, community reporting)
2. Label with multiple reviewers
3. Fine-tune ensemble models on the extended dataset
4. Evaluate against a held-out adversarial set before deployment

### 10.6 Calibrated Confidence Scores

The softmax outputs of classification models are not calibrated probabilities. Applying Platt scaling or temperature scaling post-training would convert model scores into reliable probability estimates, making the 0.45 verdict threshold more principled.

---

## 11. ACADEMIC CONTRIBUTION SUMMARY

### 11.1 Multimodal Ensemble Architecture in a Single System

The primary architectural contribution is the unification of image, audio, and video deepfake detection in a single cohesive system behind one API surface. Prior academic work typically addresses one modality in isolation. This system routes all three through the same gateway, applies common structural patterns (ensemble voting, confidence-based escalation, human-readable explanation), and returns a normalised verdict format regardless of media type. The routing logic itself — MIME + extension heuristic in a typed language gateway forwarding to a Python ML service — demonstrates a practical microservice architecture for heterogeneous AI workloads.

### 11.2 VLM-as-Fallback Pattern

The use of a Vision-Language Model (InternVL2-2B / Claude Haiku) as a fallback for an ensemble of discriminative classifiers represents a novel architectural pattern for academic investigation. The hypothesis is that a VLM's general visual reasoning capability can substitute for ensemble agreement when the specialist classifiers fail to reach consensus. The results (§6, §7.3) show that this pattern improves human-readable explainability but does not solve the core generalisation problem — VLMs reason from quality heuristics, not forensic artefacts. This negative result is academically valuable: it scopes the limitations of VLM-based fallback for forensic classification tasks.

### 11.3 Heuristic Routing Layer in a Typed Language Gateway

The six override rules in `VerificationController.cs` represent an explicit, auditable, version-controlled policy layer that sits between ML inference and verdict output. This is architecturally distinct from approaches that embed post-processing logic inside the ML service. The C# gateway's policy is readable by non-ML engineers, can be reviewed for compliance purposes, and can be updated without touching the Python inference stack. This separation of *inference* from *policy* is an architectural pattern worth documenting in the context of the EU AI Act, which requires that high-risk AI system behaviour be explainable and auditable.

### 11.4 EU AI Act Compliance Demonstrator

The integration of AI disclosure labelling (Article 50), machine-readable provenance manifests (Article 13), and human-readable explanations into a working prototype provides concrete implementation evidence for how these regulatory requirements can be operationalised in a web application. The thesis documents both what was implemented and — critically — what gaps remain, providing a gap analysis that academic literature on AI governance often lacks.

### 11.5 The Generalisation Gap Finding

The most significant empirical finding of this project is the systematic failure of current public HuggingFace deepfake detection models against current-generation AI content. Across multiple test cases involving images from state-of-the-art text-to-image models and video from professional deepfake tools, the ensemble consistently returned low fake scores despite the content being demonstrably synthetic. This finding replicates and extends prior literature on the generalisation gap (e.g., Cozzolino et al., 2018; Wang et al., 2020) to the 2024–2025 generation of AI content, providing updated empirical grounding for the claim that the detection arms race continues to favour generation.

### 11.6 Practical Cost-Accuracy Trade-off Documentation

The system documents an explicit cost-accuracy trade-off in its escalation logic: calling Claude Haiku only on uncertain cases rather than universally. The escalation threshold design (disagreement-based rather than confidence-based, following the Bug #2 fix) provides a reproducible example of how escalation logic must be semantically grounded in what the confidence signal actually measures.

---

*End of technical report. All code references are to the current state of the codebase as of 2026-05-23. Items marked [NEEDS CLARIFICATION] require supplemental information from the developer before inclusion in the final thesis.*
