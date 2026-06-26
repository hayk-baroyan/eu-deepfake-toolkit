using Microsoft.AspNetCore.Mvc;
using System.Text.Json.Nodes;

namespace DeepfakeToolkit.Backend.Controllers
{
    [ApiController]
    [Route("api/verification")]
    public class VerificationController : ControllerBase
    {
        private readonly IWebHostEnvironment _env;

        public VerificationController(IWebHostEnvironment env)
        {
            _env = env;
        }

        [HttpPost("upload")]
        public async Task<IActionResult> VerifyMedia([FromForm] IFormFile file)
        {
            if (file == null || file.Length == 0)
                return BadRequest(new { error = "No file uploaded." });

            var uploads = Path.Combine(_env.ContentRootPath, "Uploads");
            if (!Directory.Exists(uploads)) Directory.CreateDirectory(uploads);

            var filePath = Path.Combine(uploads, file.FileName);
            using (var stream = new FileStream(filePath, FileMode.Create))
            {
                await file.CopyToAsync(stream);
            }

            double finalConfidenceScore = 0.0;
            bool isSyntheticResult = false;
            string aiReasoning = "Forensic analysis unavailable.";
            string pipelineName = "Quad-Expert-Heuristic-Ensemble";

            try
            {
                Console.WriteLine("\n==================================================");
                Console.WriteLine($"[System] Analyzing File: {file.FileName}");
                
                using var client = new HttpClient();
                client.Timeout = TimeSpan.FromMinutes(10); // video frame analysis can take several minutes on CPU

                byte[] fileBytes = await System.IO.File.ReadAllBytesAsync(filePath);
                using var content = new MultipartFormDataContent();

                // --- THE MULTIMODAL ROUTER ---
                var mimeType = file.ContentType.ToLower();
                var extension = Path.GetExtension(file.FileName).ToLower();
                bool isAudio = mimeType.StartsWith("audio/") || extension == ".mp3" || extension == ".wav" || extension == ".m4a";
                bool isVideo = mimeType.StartsWith("video/") || extension == ".mp4";

                var mediaContent = new ByteArrayContent(fileBytes);
                mediaContent.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(
                    isAudio ? "audio/mpeg" :
                    isVideo ? "video/mp4" :
                    (file.FileName.EndsWith(".png") ? "image/png" : "image/jpeg")
                );
                content.Add(mediaContent, "file", Path.GetFileName(filePath));

                string targetEndpoint = isAudio
                    ? "http://127.0.0.1:8000/analyze-audio"
                    : isVideo
                        ? "http://127.0.0.1:8000/analyze-video"
                        : "http://127.0.0.1:8000/analyze";
                
                Console.WriteLine($"[System] Transmitting to LOCAL Python Microservice ({targetEndpoint})...");
                var response = await client.PostAsync(targetEndpoint, content);
                var responseString = await response.Content.ReadAsStringAsync();

                if (response.IsSuccessStatusCode)
                {
                    var json = JsonNode.Parse(responseString)?.AsObject();
                    
                    if (json != null && json.ContainsKey("error"))
                    {
                        Console.WriteLine($"[CRITICAL] Python Logic Error: {json["error"]}");
                        aiReasoning = "AI Engine encountered a processing error.";
                    }
                    else if (json != null)
                    {
                        if (isVideo)
                        {
                            // --- HANDLE VIDEO RESPONSE ---
                            double videoFakeScore = json["weighted_fake_score"]?.GetValue<double>() ?? 0.0;
                            string videoVerdict = json["verdict"]?.ToString() ?? "UNCERTAIN";
                            int framesAnalyzed = json["frames_analyzed"]?.GetValue<int>() ?? 0;
                            int framesEscalated = json["frames_escalated"]?.GetValue<int>() ?? 0;
                            string videoReasoning = json["reasoning"]?.ToString() ?? "";

                            finalConfidenceScore = videoFakeScore;
                            isSyntheticResult = videoFakeScore > 0.45;
                            pipelineName = "Video-Frame-Ensemble";

                            aiReasoning = isSyntheticResult
                                ? $"**[VIDEO FORENSICS DETECTED SYNTHETIC CONTENT]**\n{framesAnalyzed} frames analyzed, {framesEscalated} escalated to Claude.\n\n{videoReasoning}"
                                : $"**[VIDEO FORENSICS CONFIRMED AUTHENTIC]**\n{framesAnalyzed} frames analyzed, {framesEscalated} escalated to Claude.\n\n{videoReasoning}";

                            Console.WriteLine($"[Forensics] Video Threat Level: {finalConfidenceScore:P2} | Frames: {framesAnalyzed} | Escalated: {framesEscalated}");
                        }
                        else if (isAudio)
                        {
                            // --- HANDLE AUDIO RESPONSE ---
                            string audioLabel = json["label"]?.ToString().ToLower() ?? "unknown";
                            double audioScore = json["score"]?.GetValue<double>() ?? 0.0;
                            
                            // Does the AI think this is cloned/spoofed?
                            bool isFakeLabel = audioLabel.Contains("fake") || audioLabel.Contains("spoof") || audioLabel.Contains("ai");
                            
                            finalConfidenceScore = isFakeLabel ? audioScore : (1.0 - audioScore);
                            isSyntheticResult = finalConfidenceScore > 0.55;
                            
                            pipelineName = "Audio-Spectrogram-Classification";
                            aiReasoning = isSyntheticResult 
                                ? $"**[AUDIO FORENSICS DETECTED SYNTHESIS]**\nSpectral analysis indicates an {finalConfidenceScore:P1} probability of voice cloning or artificial generation." 
                                : $"**[AUDIO FORENSICS CONFIRMED AUTHENTIC]**\nSpectral analysis indicates natural human vocal patterns with {1.0 - finalConfidenceScore:P1} confidence.";
                                
                            Console.WriteLine($"[Forensics] Audio Threat Level: {finalConfidenceScore:P2}");
                        }
                        else
                        {
                            // --- HANDLE VISUAL RESPONSE ---
                            double scoreFace = ExtractFakeScore(json["expert_face"]?.AsArray());
                            double scoreGeneral = ExtractFakeScore(json["expert_general"]?.AsArray());
                            double scoreDiffusion = ExtractFakeScore(json["expert_diffusion"]?.AsArray());
                            double scoreMeta = ExtractFakeScore(json["expert_meta"]?.AsArray());

                            // Trust Python's pre-computed score if present; recompute with new weights only as fallback.
                            if (json.ContainsKey("weighted_fake_score"))
                                finalConfidenceScore = json["weighted_fake_score"]?.GetValue<double>() ?? 0.0;
                            else
                                finalConfidenceScore = (scoreFace * 0.15) + (scoreGeneral * 0.30) + (scoreDiffusion * 0.25) + (scoreMeta * 0.30);

                            // If Claude ran as a fallback, use its structured output; otherwise use InternVL2 reasoning.
                            if (json.ContainsKey("verdict"))
                            {
                                string verdict = json["verdict"]?.ToString() ?? "UNCERTAIN";
                                string claudeReasoning = json["reasoning"]?.ToString() ?? "No reasoning provided.";
                                var indicatorsNode = json["indicators"]?.AsArray();
                                string indicatorList = "";
                                if (indicatorsNode != null)
                                {
                                    var parts = new List<string>();
                                    foreach (var item in indicatorsNode)
                                        parts.Add(item?.ToString() ?? "");
                                    indicatorList = string.Join(", ", parts);
                                }
                                aiReasoning = $"**[CLAUDE FORENSIC ANALYSIS — {verdict}]**\n{claudeReasoning}" +
                                    (string.IsNullOrEmpty(indicatorList) ? "" : $"\n\nKey Indicators: {indicatorList}");
                            }
                            else
                            {
                                aiReasoning = json["ai_reasoning"]?.ToString() ?? "No reasoning provided.";
                            }

                            // The Thesis Overrides
                            if (scoreFace > 0.50 && scoreGeneral <= 0.03 && scoreDiffusion <= 0.02)
                            {
                                finalConfidenceScore = (scoreFace * 0.1) + (scoreGeneral * 0.45) + (scoreDiffusion * 0.45);
                                aiReasoning = "**[SYSTEM EXCEPTION: Computational Photography Detected. Facial smoothing ignored due to authentic background physics.]**\n\n" + aiReasoning;
                            }
                            else if (scoreGeneral > 0.75)
                            {
                                finalConfidenceScore = scoreGeneral;
                                aiReasoning = "**[SYSTEM OVERRIDE: High probability of Digital Spoofing or Screen Recording detected.]**\n\n" + aiReasoning;
                            }
                            else if (scoreFace > 0.85 && scoreDiffusion > 0.05)
                            {
                                finalConfidenceScore = scoreFace;
                                aiReasoning = "**[SYSTEM OVERRIDE: Critical synthetic facial manipulation detected.]**\n\n" + aiReasoning;
                            }
                            else if (scoreFace > 0.25 && scoreGeneral > 0.20 && scoreDiffusion > 0.05)
                            {
                                finalConfidenceScore = (scoreFace * 0.45) + (scoreGeneral * 0.35) + (scoreDiffusion * 0.20);
                                aiReasoning = "**[SYSTEM OVERRIDE: Multi-Signal Consensus. All experts report suspicion at varying levels.]**\n\n" + aiReasoning;
                            }
                            else if (scoreFace > 0.30 && scoreGeneral > 0.15 && scoreDiffusion < 0.15)
                            {
                                finalConfidenceScore = (scoreFace * 0.6) + (scoreGeneral * 0.4);
                                aiReasoning = "**[SYSTEM OVERRIDE: Generational Evasion Detected. Modern diffusion fingerprints suppressed but facial anomalies persist.]**\n\n" + aiReasoning;
                            }
                            else if (scoreFace > 0.25 && scoreGeneral >= 0.04 && scoreGeneral < 0.20 && scoreDiffusion < 0.15)
                            {
                                finalConfidenceScore = Math.Min(scoreFace * 1.8, 1.0);
                                aiReasoning = "**[SYSTEM OVERRIDE: Ultra-Stealth AI Detected. Mild facial anomalies with suppressed diffusion signature.]**\n\n" + aiReasoning;
                            }

                            isSyntheticResult = finalConfidenceScore > 0.45;

                            Console.WriteLine($"[Forensics] Face: {scoreFace:P1} | General: {scoreGeneral:P1} | Diffusion: {scoreDiffusion:P1} | Meta: {scoreMeta:P1}");
                            Console.WriteLine($"[Forensics] Final Threat Level: {finalConfidenceScore:P2}");
                        }
                        
                        Console.WriteLine($"[Verdict]   Synthetic Flag: {isSyntheticResult}");
                        Console.WriteLine("==================================================\n");
                    }
                }
                else
                {
                    aiReasoning = $"Python server returned HTTP {response.StatusCode}.";
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[Critical Error] Connection to Python failed: {ex.Message}");
                aiReasoning = "Error: Detection engine is offline. Please ensure Python main.py is running.";
            }

            return Ok(new
            {
                is_synthetic = isSyntheticResult,
                confidence = Math.Round(finalConfidenceScore, 4),
                explanation = aiReasoning,
                pipeline = pipelineName,
                timestamp = DateTime.UtcNow
            });
        }

        private double ExtractFakeScore(JsonArray? results)
        {
            if (results == null) return 0.0;

            foreach (var node in results)
            {
                var label = node?["label"]?.ToString().ToLower() ?? "";
                var score = node?["score"]?.GetValue<double>() ?? 0.0;

                if (label.Contains("fake") || 
                    label.Contains("synthetic") || 
                    label.Contains("ai") || 
                    label.Contains("artificial") || 
                    label == "label_1")
                {
                    return score;
                }
            }
            return 0.0;
        }
    }
}