import json
import os
import re
import asyncio
from pathlib import Path
import anthropic
from dotenv import load_dotenv

load_dotenv(Path(__file__).parent / ".env")

client = anthropic.Anthropic(api_key=os.getenv("ANTHROPIC_API_KEY"))

SYSTEM_PROMPT = """
You are an expert deepfake detection system.
Analyze the provided image and determine if it is AI-generated or a real photograph.
Respond ONLY in this JSON format, no preamble:
{
  "verdict": "AI_GENERATED" | "REAL" | "UNCERTAIN",
  "confidence": 0.0-1.0,
  "reasoning": "brief explanation of key artifacts or indicators",
  "indicators": ["list", "of", "specific", "visual", "cues"]
}
"""


async def analyze_with_claude(image_b64: str, media_type: str = "image/jpeg") -> dict:
    """Call Anthropic Claude as a fallback analyzer.

    Returns a dict parsed from Claude or a safe fallback on error.
    """
    print(f"ANTHROPIC_API_KEY loaded: {bool(os.getenv('ANTHROPIC_API_KEY'))}")
    try:
        # Anthropic Python SDK is synchronous; run in a thread to avoid blocking
        def call_blocking():
            return client.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=512,
                system=SYSTEM_PROMPT,
                messages=[{
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": media_type,
                                "data": image_b64,
                            },
                        },
                        {
                            "type": "text",
                            "text": "Analyze this image for deepfake detection.",
                        },
                    ],
                }],
            )

        resp = await asyncio.to_thread(call_blocking)

        # Extract text from the first text content block
        raw_text = next(
            (block.text for block in resp.content if block.type == "text"),
            None,
        )
        if not raw_text:
            return {"verdict": "UNCERTAIN", "confidence": 0.0, "reasoning": "Claude returned non-JSON response", "indicators": []}

        # Extract JSON substring from the response text
        m = re.search(r"\{(?:.*)\}", raw_text, re.S)
        if not m:
            return {"verdict": "UNCERTAIN", "confidence": 0.0, "reasoning": "Claude returned non-JSON response", "indicators": []}

        result = json.loads(m.group(0))

        return {
            "verdict": result.get("verdict", "UNCERTAIN"),
            "confidence": float(result.get("confidence", 0.0)),
            "reasoning": result.get("reasoning", ""),
            "indicators": result.get("indicators", []),
        }

    except Exception as e:
        print(f"Claude API error: {e}")
        return {"verdict": "UNCERTAIN", "confidence": 0.0, "reasoning": f"Claude API error: {str(e)}", "indicators": []}
