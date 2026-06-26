from pathlib import Path
from dotenv import load_dotenv
load_dotenv(Path(__file__).parent / ".env")

import torch
import torchvision.transforms as T
from fastapi import FastAPI, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from transformers import AutoTokenizer, AutoModel, pipeline, AutoModelForAudioClassification, AutoFeatureExtractor
from PIL import Image
import io
import uvicorn
import os
import librosa
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
from torchvision.transforms.functional import InterpolationMode
import base64
from claude_analyzer import analyze_with_claude

def detect_media_type(data: bytes) -> str:
    if data[:8] == b'\x89PNG\r\n\x1a\n':
        return "image/png"
    if data[:2] == b'\xff\xd8':
        return "image/jpeg"
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return "image/webp"
    if data[:6] in (b'GIF87a', b'GIF89a'):
        return "image/gif"
    return "image/jpeg"

os.environ['TF_CPP_MIN_LOG_LEVEL'] = '3'
app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["POST", "OPTIONS"],
    allow_headers=["*"],
)

# Escalate to Claude when experts disagree by more than this spread (0–1 scale).
# Models agreeing on "real" → spread near 0 → no escalation (fixes Bug 1 & 2).
DISAGREEMENT_THRESHOLD = 0.25
# Kept separate for the audio path, which measures single-model score confidence.
AUDIO_CONFIDENCE_THRESHOLD = 0.72

def preprocess_image(image, input_size=448):
    transform = T.Compose([
        T.Resize((input_size, input_size), interpolation=InterpolationMode.BICUBIC),
        T.ToTensor(),
        T.Normalize(mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225))
    ])
    return transform(image).unsqueeze(0).to(torch.float32)

def extract_fake_score(results):
    try:
        if results is None: return 0.0
        for node in results:
            label = (node.get('label') or '').lower()
            score = float(node.get('score') or 0.0)
            if ('fake' in label) or ('synthetic' in label) or ('ai' in label) or ('artificial' in label) or label == 'label_1':
                return score
    except Exception:
        return 0.0
    return 0.0

print("==================================================")
print("[System] Booting MULTIMODAL ENSEMBLE (CPU)...")
print("==================================================")

# 1. VISUAL EXPERTS
expert_face = pipeline("image-classification", model="prithivMLmods/Deep-Fake-Detector-v2-Model", device=-1)
expert_general = pipeline("image-classification", model="umm-maybe/AI-image-detector", device=-1)
expert_diffusion = pipeline("image-classification", model="dima806/ai_vs_human_generated_image_detection", device=-1)
expert_meta = pipeline("image-classification", model="dima806/deepfake_vs_real_image_detection", device=-1)
expert_faceswap = pipeline("image-classification", model="Wvolf/ViT_Deepfake_Detection", device=-1)
print("[System] Face Swap Expert (ViT) loaded.")

# 2. AUDIO EXPERT
audio_model_id = "mo-thecreator/deepfake-audio-detection"
audio_extractor = AutoFeatureExtractor.from_pretrained(audio_model_id)
audio_model = AutoModelForAudioClassification.from_pretrained(audio_model_id)
print(f"[Audio Model Labels]: {audio_model.config.id2label}")

# 3. THE VISUAL BRAIN
model_path = "OpenGVLab/InternVL2-2B"
tokenizer = AutoTokenizer.from_pretrained(model_path, trust_remote_code=True)
model = AutoModel.from_pretrained(model_path, torch_dtype=torch.float32, low_cpu_mem_usage=True, trust_remote_code=True, device_map={"": "cpu"}).eval()

@app.post("/analyze")
async def analyze_image(file: UploadFile = File(...)):
    # ... (Keep your existing image analysis logic exactly as it is) ...
    try:
        contents = await file.read()
        image = Image.open(io.BytesIO(contents)).convert("RGB")
        
        res_a = expert_face(image)
        res_b = expert_general(image)
        res_c = expert_diffusion(image)
        res_d = expert_meta(image)
        res_e = expert_faceswap(image)
        
        pixel_values = preprocess_image(image)
        soft_prompt = (
            "<image>\nAct as a digital forensic expert analyzing for AI generation. "
            "Evaluate physical realism. CAUTION: Modern AI often creates 'hyper-realism'—skin that is too smooth, "
            "perfectly symmetrical features without pores or blemishes, or overly perfect lighting. "
            "If you see natural imperfections, conclude 'NO'. "
            "If you observe unnatural perfection (plastic skin) OR logical errors (warped background), conclude 'YES'. "
            "Explain your reasoning based on these criteria."
        )
        
        output = model.chat(tokenizer, pixel_values, soft_prompt, dict(max_new_tokens=200))
        response = output[0] if isinstance(output, (list, tuple)) else str(output)

        score_face = extract_fake_score(res_a)
        score_general = extract_fake_score(res_b)
        score_diffusion = extract_fake_score(res_c)
        score_meta = extract_fake_score(res_d)
        score_faceswap = extract_fake_score(res_e)

        # Weighted fake probability: face=0.15, general=0.25, diffusion=0.20, meta=0.25, faceswap=0.15
        weighted_fake_score = (
            (score_face     * 0.15) +
            (score_general  * 0.25) +
            (score_diffusion* 0.20) +
            (score_meta     * 0.25) +
            (score_faceswap * 0.15)
        )
        # Confidence in the verdict: 0 = maximally uncertain (0.5), 1 = maximally certain.
        ensemble_confidence = abs(weighted_fake_score - 0.5) * 2
        # Spread across all five experts — used to gate Claude escalation.
        model_disagreement = max(score_face, score_general, score_diffusion, score_meta, score_faceswap) - min(score_face, score_general, score_diffusion, score_meta, score_faceswap)

        base_response = {
            "expert_face": res_a,
            "expert_general": res_b,
            "expert_diffusion": res_c,
            "expert_meta": res_d,
            "expert_faceswap": res_e,
            "ai_reasoning": response,
            "weighted_fake_score": round(weighted_fake_score, 4)
        }

        # Escalate when experts disagree OR score is in the suspicious gray zone.
        escalation_reason = "expert_disagreement" if model_disagreement > DISAGREEMENT_THRESHOLD else "gray_zone_score"
        if model_disagreement > DISAGREEMENT_THRESHOLD or (0.10 < weighted_fake_score < 0.45):
            try:
                image_b64 = base64.b64encode(contents).decode('utf-8')
                claude_result = await analyze_with_claude(image_b64, detect_media_type(contents))

                # Merge responses with clear fields for the gateway to consume
                merged = dict(base_response)
                merged.update({
                    "source": "claude_fallback",
                    "verdict": claude_result.get("verdict"),
                    "confidence": claude_result.get("confidence"),
                    "reasoning": claude_result.get("reasoning"),
                    "indicators": claude_result.get("indicators", []),
                    "ensemble_confidence": ensemble_confidence,
                    "model_disagreement": model_disagreement,
                    "escalation_reason": escalation_reason
                })
                return merged
            except Exception:
                # On failure, return base response (do not break existing behavior)
                return base_response

        return base_response
    except Exception as e:
        return {"error": str(e)}

# --- NEW: AUDIO ANALYSIS ENDPOINT ---
@app.post("/analyze-audio")
async def analyze_audio(file: UploadFile = File(...)):
    try:
        # Save temp file
        temp_path = f"temp_{file.filename}"
        with open(temp_path, "wb") as buffer:
            buffer.write(await file.read())

        # Load audio using librosa (handles mp3, wav, etc.)
        # Sampling rate must match the extractor's expected rate (usually 16000Hz)
        waveform, sample_rate = librosa.load(temp_path, sr=audio_extractor.sampling_rate)
        
        # Prepare inputs
        inputs = audio_extractor(waveform, sampling_rate=sample_rate, return_tensors="pt")
        
        # Run inference
        with torch.no_grad():
            logits = audio_model(**inputs).logits

        # Get probabilities
        predicted_class_id = logits.argmax().item()
        predicted_label = audio_model.config.id2label[predicted_class_id]
        
        # Clean up temp file
        os.remove(temp_path)
        
        # Calculate a rough probability score (0.0 to 1.0)
        probabilities = torch.nn.functional.softmax(logits, dim=-1)
        score = probabilities[0][predicted_class_id].item()

        # If model confidence is low, generate a spectrogram image and call Claude as fallback
        try:
            model_confidence = float(score)
            if model_confidence < AUDIO_CONFIDENCE_THRESHOLD:
                # Generate mel spectrogram
                S = librosa.feature.melspectrogram(y=waveform, sr=sample_rate, n_mels=128)
                S_dB = librosa.power_to_db(S, ref=np.max) if 'np' in globals() or 'np' else librosa.power_to_db(S, ref=S.max())

                fig = plt.Figure()
                canvas = fig.subplots()
                canvas.axis('off')
                canvas.imshow(S_dB, aspect='auto', origin='lower', cmap='viridis')

                buf = io.BytesIO()
                fig.savefig(buf, format='jpeg', bbox_inches='tight', pad_inches=0)
                plt.close(fig)
                buf.seek(0)

                spectrogram_b64 = base64.b64encode(buf.read()).decode('utf-8')
                claude_result = await analyze_with_claude(spectrogram_b64)

                merged = {
                    "label": predicted_label.lower(),
                    "score": score,
                    "source": "claude_fallback",
                    "verdict": claude_result.get("verdict"),
                    "confidence": claude_result.get("confidence"),
                    "reasoning": claude_result.get("reasoning"),
                    "indicators": claude_result.get("indicators", []),
                    "model_confidence": model_confidence,
                    "escalation_reason": "low_audio_confidence"
                }

                # Clean up temp file
                os.remove(temp_path)
                return merged
        except Exception:
            # If any step fails, fall back to returning the original audio result
            pass

        # mo-thecreator/deepfake-audio-detection returns "FAKE"/"REAL"; lowercased to "fake"/"real".
        # C# gateway interprets via Contains("fake") — no Python-side label mapping needed.
        return {
            "label": predicted_label.lower(),
            "score": score
        }

    except Exception as e:
         if os.path.exists(temp_path): os.remove(temp_path)
         print(f"[Audio Error] {str(e)}")
         return {"error": str(e)}

@app.post("/analyze-video")
async def analyze_video(file: UploadFile = File(...)):
    temp_path = f"temp_{file.filename}"
    frames_dir = f"frames_{file.filename}"
    try:
        # Save uploaded mp4
        with open(temp_path, "wb") as buffer:
            buffer.write(await file.read())

        # Extract 1 frame every 30 frames using opencv
        import cv2
        os.makedirs(frames_dir, exist_ok=True)
        cap = cv2.VideoCapture(temp_path)
        frame_count = 0
        saved_frames = []
        while True:
            ret, frame = cap.read()
            if not ret:
                break
            if frame_count % 30 == 0:
                frame_path = f"{frames_dir}/frame_{frame_count}.jpg"
                cv2.imwrite(frame_path, frame)
                saved_frames.append(frame_path)
            frame_count += 1
        cap.release()

        if not saved_frames:
            return {"error": "No frames could be extracted from video"}

        # Analyze each frame using existing ensemble logic
        all_fake_scores = []
        frames_escalated = 0
        last_claude_result = None

        for frame_path in saved_frames:
            frame_image = Image.open(frame_path).convert("RGB")

            res_a = expert_face(frame_image)
            res_b = expert_general(frame_image)
            res_c = expert_diffusion(frame_image)
            res_d = expert_meta(frame_image)
            res_e = expert_faceswap(frame_image)

            score_face = extract_fake_score(res_a)
            score_general = extract_fake_score(res_b)
            score_diffusion = extract_fake_score(res_c)
            score_meta = extract_fake_score(res_d)
            score_faceswap = extract_fake_score(res_e)

            weighted = (
                (score_face      * 0.15) +
                (score_general   * 0.25) +
                (score_diffusion * 0.20) +
                (score_meta      * 0.25) +
                (score_faceswap  * 0.15)
            )
            all_fake_scores.append(weighted)

            disagreement = max(score_face, score_general, score_diffusion, score_meta, score_faceswap) - \
                          min(score_face, score_general, score_diffusion, score_meta, score_faceswap)

            if disagreement > DISAGREEMENT_THRESHOLD or (0.10 < weighted < 0.45):
                with open(frame_path, "rb") as f:
                    frame_b64 = base64.b64encode(f.read()).decode("utf-8")
                claude_result = await analyze_with_claude(frame_b64)
                last_claude_result = claude_result
                frames_escalated += 1

        avg_fake_score = sum(all_fake_scores) / len(all_fake_scores) if all_fake_scores else 0.0

        if frames_escalated > 0 and last_claude_result is not None:
            claude_verdict = last_claude_result.get("verdict", "UNCERTAIN")
            claude_confidence = float(last_claude_result.get("confidence", 0.0))

            if claude_verdict == "AI_GENERATED":
                avg_fake_score = (avg_fake_score * 0.5) + (claude_confidence * 0.5)
            elif claude_verdict == "REAL":
                avg_fake_score = (avg_fake_score * 0.5) + ((1 - claude_confidence) * 0.5)
            # UNCERTAIN — keep avg_fake_score as is

        verdict = "AI_GENERATED" if avg_fake_score > 0.45 else "REAL"
        confidence = avg_fake_score if avg_fake_score > 0.5 else 1 - avg_fake_score

        result = {
            "weighted_fake_score": round(avg_fake_score, 4),
            "verdict": verdict,
            "confidence": round(confidence, 4),
            "frames_analyzed": len(saved_frames),
            "frames_escalated": frames_escalated,
            "source": "claude_fallback" if frames_escalated > 0 else "ensemble",
            "reasoning": last_claude_result.get("reasoning") if last_claude_result else None,
            "indicators": last_claude_result.get("indicators", []) if last_claude_result else []
        }
        return result

    except Exception as e:
        print(f"[Video Error] {str(e)}")
        return {"error": str(e)}
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)
        if os.path.exists(frames_dir):
            import shutil
            shutil.rmtree(frames_dir)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)