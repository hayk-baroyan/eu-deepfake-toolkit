import { useState, useRef } from 'react';
import AiDisclosure from './components/AiDisclosure';
import ProvenanceManifest from './components/ProvenanceManifest';
import { analyzeImage, analyzeAudio } from './services/deepfakeApi';

const GATEWAY_URL = 'http://localhost:5262';
const MAX_FILE_SIZE = 50 * 1024 * 1024;

// ── Score helpers (mirrors Python extract_fake_score) ─────────────────────
function extractFakeScore(arr) {
  if (!arr) return 0;
  for (const n of arr) {
    const l = (n.label || '').toLowerCase();
    if (['fake', 'synthetic', 'ai', 'artificial'].some(k => l.includes(k)) || l === 'label_1')
      return parseFloat(n.score) || 0;
  }
  return 0;
}

function deriveImageVerdict(result) {
  if (result.verdict != null && result.confidence != null)
    return { verdict: result.verdict, confidence: parseFloat(result.confidence) };
  const face = extractFakeScore(result.expert_face);
  const general = extractFakeScore(result.expert_general);
  const diffusion = extractFakeScore(result.expert_diffusion);
  const confidence = face * 0.2 + general * 0.4 + diffusion * 0.4;
  return { verdict: confidence > 0.7 ? 'AI_GENERATED' : confidence > 0.4 ? 'UNCERTAIN' : 'REAL', confidence };
}

function deriveAudioVerdict(result) {
  if (result.verdict != null && result.confidence != null)
    return { verdict: result.verdict, confidence: parseFloat(result.confidence) };
  const label = (result.label || '').toLowerCase();
  const isFake = label.includes('fake') || label.includes('spoof');
  const score = parseFloat(result.score) || 0;
  return { verdict: isFake && score > 0.5 ? 'AI_GENERATED' : !isFake && score > 0.5 ? 'REAL' : 'UNCERTAIN', confidence: score };
}

function deriveVideoVerdict(result) {
  return { verdict: result.is_synthetic ? 'AI_GENERATED' : 'REAL', confidence: parseFloat(result.confidence) || 0 };
}

const VERDICT_STYLES = {
  AI_GENERATED: { badge: 'bg-red-950 border-red-500 text-red-400', bar: 'bg-red-500', text: 'text-red-400', label: 'AI GENERATED' },
  REAL:         { badge: 'bg-green-950 border-green-500 text-green-400', bar: 'bg-green-500', text: 'text-green-400', label: 'REAL' },
  UNCERTAIN:    { badge: 'bg-yellow-950 border-yellow-500 text-yellow-400', bar: 'bg-yellow-500', text: 'text-yellow-400', label: 'UNCERTAIN' },
};

function ConfidenceBar({ confidence, styles }) {
  const pct = (confidence * 100).toFixed(1);
  return (
    <div className="flex-1">
      <div className="flex justify-between text-xs text-gray-400 mb-1">
        <span>Confidence</span>
        <span className={styles.text}>{pct}%</span>
      </div>
      <div className="h-2 bg-slate-700 rounded-full overflow-hidden">
        <div className={`h-full rounded-full transition-all ${styles.bar}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function VerdictPanel({ result, mode }) {
  const derived = mode === 'image' ? deriveImageVerdict(result) : deriveAudioVerdict(result);
  const { verdict, confidence } = derived;
  const styles = VERDICT_STYLES[verdict] || VERDICT_STYLES.UNCERTAIN;
  const isClaude = result.source === 'claude_fallback';

  return (
    <div className="space-y-4 mt-4 pt-4 border-t border-slate-700">
      <div className="flex items-center gap-4">
        <div className={`px-4 py-2 rounded-lg border-2 font-bold text-base tracking-wider whitespace-nowrap ${styles.badge}`}>
          {styles.label}
        </div>
        <ConfidenceBar confidence={confidence} styles={styles} />
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500 uppercase tracking-wider">Source:</span>
        <span className={`text-xs font-mono px-2 py-0.5 rounded border ${isClaude ? 'bg-purple-950 text-purple-400 border-purple-700' : 'bg-slate-800 text-blue-400 border-slate-600'}`}>
          {isClaude ? 'claude_fallback' : 'ensemble'}
        </span>
        {isClaude && result.escalation_reason && (
          <span className="text-xs text-gray-600">({result.escalation_reason.replace(/_/g, ' ')})</span>
        )}
      </div>

      {isClaude && (
        <div className="space-y-3">
          {result.reasoning && (
            <div>
              <p className="text-xs text-gray-500 uppercase tracking-wider mb-1">Claude Reasoning</p>
              <p className="text-sm text-gray-300 leading-relaxed bg-black/30 p-3 rounded font-mono">{result.reasoning}</p>
            </div>
          )}
          {result.indicators?.length > 0 && (
            <div>
              <p className="text-xs text-gray-500 uppercase tracking-wider mb-2">Indicators</p>
              <div className="flex flex-wrap gap-2">
                {result.indicators.map((ind, i) => (
                  <span key={i} className="text-xs px-2 py-1 bg-slate-800 border border-slate-600 text-gray-300 rounded-full">{ind}</span>
                ))}
              </div>
            </div>
          )}
          {(result.ensemble_confidence != null || result.model_confidence != null) && (
            <p className="text-xs text-gray-500">
              Original {mode} confidence:{' '}
              <span className="text-yellow-400 font-mono">
                {((result.ensemble_confidence ?? result.model_confidence) * 100).toFixed(1)}%
              </span>{' '}
              — below threshold, escalated to Claude
            </p>
          )}
        </div>
      )}

      {mode === 'image' && !isClaude && (
        <div className="space-y-2">
          <p className="text-xs text-gray-500 uppercase tracking-wider">Expert Scores (fake probability)</p>
          {[
            { label: 'Face Expert',     score: extractFakeScore(result.expert_face) },
            { label: 'General Expert',  score: extractFakeScore(result.expert_general) },
            { label: 'Diffusion Expert',score: extractFakeScore(result.expert_diffusion) },
            { label: 'Meta Expert',     score: extractFakeScore(result.expert_meta) },
            { label: 'Faceswap Expert', score: extractFakeScore(result.expert_faceswap) },
          ].map(({ label, score }) => (
            <div key={label}>
              <div className="flex justify-between text-xs text-gray-400 mb-0.5">
                <span>{label}</span><span>{(score * 100).toFixed(1)}%</span>
              </div>
              <div className="h-1.5 bg-slate-700 rounded-full overflow-hidden">
                <div className="h-full bg-slate-400 rounded-full" style={{ width: `${score * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {mode === 'image' && result.ai_reasoning && (
        <div>
          <p className="text-xs text-gray-500 uppercase tracking-wider mb-1">Visual Reasoning</p>
          <p className="text-sm text-gray-300 leading-relaxed bg-black/30 p-3 rounded font-mono whitespace-pre-wrap">{result.ai_reasoning}</p>
        </div>
      )}

      {mode === 'audio' && (
        <div className="flex gap-4">
          <div className="bg-slate-800 p-3 rounded flex-1 border border-slate-600">
            <p className="text-xs text-gray-400 uppercase tracking-wider">Label</p>
            <p className="text-lg font-bold text-blue-400 uppercase">{result.label || '—'}</p>
          </div>
          <div className="bg-slate-800 p-3 rounded flex-1 border border-slate-600">
            <p className="text-xs text-gray-400 uppercase tracking-wider">Model Score</p>
            <p className="text-lg font-bold text-blue-400">{((result.score || 0) * 100).toFixed(1)}%</p>
          </div>
        </div>
      )}
    </div>
  );
}

function VideoVerdictPanel({ result }) {
  const { verdict, confidence } = deriveVideoVerdict(result);
  const styles = VERDICT_STYLES[verdict] || VERDICT_STYLES.UNCERTAIN;

  return (
    <div className="space-y-4 mt-4 pt-4 border-t border-slate-700">
      <div className="flex items-center gap-4">
        <div className={`px-4 py-2 rounded-lg border-2 font-bold text-base tracking-wider whitespace-nowrap ${styles.badge}`}>
          {styles.label}
        </div>
        <ConfidenceBar confidence={confidence} styles={styles} />
      </div>

      <div className="flex gap-4 flex-wrap">
        {result.pipeline && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-500 uppercase tracking-wider">Pipeline:</span>
            <span className="text-xs font-mono px-2 py-0.5 rounded border bg-slate-800 text-blue-400 border-slate-600">
              {result.pipeline}
            </span>
          </div>
        )}
        {result.frames_analyzed != null && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-500 uppercase tracking-wider">Frames:</span>
            <span className="text-xs font-mono px-2 py-0.5 rounded border bg-slate-800 text-gray-300 border-slate-600">
              {result.frames_analyzed} analyzed · {result.frames_escalated ?? 0} escalated
            </span>
          </div>
        )}
      </div>

      {result.explanation && (
        <div>
          <p className="text-xs text-gray-500 uppercase tracking-wider mb-1">Forensic Report</p>
          <p className="text-sm text-gray-300 leading-relaxed bg-black/30 p-3 rounded font-mono whitespace-pre-wrap">{result.explanation}</p>
        </div>
      )}
    </div>
  );
}

// ── Main App ───────────────────────────────────────────────────────────────
const TABS = ['image', 'audio', 'video'];
const TAB_ACCEPT = { image: 'image/jpeg,image/png,image/webp', audio: 'audio/mpeg,audio/wav,audio/*', video: 'video/mp4' };
const TAB_HINT   = { image: 'jpg · png · webp', audio: 'mp3 · wav', video: 'mp4 only' };

function App() {
  const [activeTab, setActiveTab] = useState('image');

  const [imageFile, setImageFile]       = useState(null);
  const [imagePreview, setImagePreview] = useState(null);
  const [imageResult, setImageResult]   = useState(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError]     = useState(null);
  const [imageDragOver, setImageDragOver] = useState(false);

  const [audioFile, setAudioFile]       = useState(null);
  const [audioPreview, setAudioPreview] = useState(null);
  const [audioResult, setAudioResult]   = useState(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError]     = useState(null);
  const [audioDragOver, setAudioDragOver] = useState(false);

  const [videoFile, setVideoFile]       = useState(null);
  const [videoPreview, setVideoPreview] = useState(null);
  const [videoResult, setVideoResult]   = useState(null);
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoError, setVideoError]     = useState(null);
  const [videoDragOver, setVideoDragOver] = useState(false);

  const fileInputRef = useRef(null);

  function switchTab(tab) {
    setActiveTab(tab);
    if (tab === 'image') {
      if (imagePreview) URL.revokeObjectURL(imagePreview);
      setImageFile(null); setImagePreview(null); setImageResult(null); setImageError(null);
    } else if (tab === 'audio') {
      if (audioPreview) URL.revokeObjectURL(audioPreview);
      setAudioFile(null); setAudioPreview(null); setAudioResult(null); setAudioError(null);
    } else {
      if (videoPreview) URL.revokeObjectURL(videoPreview);
      setVideoFile(null); setVideoPreview(null); setVideoResult(null); setVideoError(null);
    }
  }

  async function runImageAnalysis(file) {
    setImageLoading(true); setImageError(null);
    try {
      const result = await analyzeImage(file);
      if (result.error) throw new Error(result.error);
      setImageResult(result);
    } catch (err) {
      setImageError(err.message);
    } finally {
      setImageLoading(false);
    }
  }

  async function runAudioAnalysis(file) {
    setAudioLoading(true); setAudioError(null);
    try {
      const result = await analyzeAudio(file);
      if (result.error) throw new Error(result.error);
      setAudioResult(result);
    } catch (err) {
      setAudioError(err.message);
    } finally {
      setAudioLoading(false);
    }
  }

  async function runVideoAnalysis(file) {
    setVideoLoading(true); setVideoError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${GATEWAY_URL}/api/verification/upload`, { method: 'POST', body: fd });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
      const result = await res.json();
      if (result.error) throw new Error(result.error);
      setVideoResult(result);
    } catch (err) {
      setVideoError(err.message);
    } finally {
      setVideoLoading(false);
    }
  }

  function handleFileSelect(file) {
    if (!file) return;
    if (file.size > MAX_FILE_SIZE) { alert('File is too large. Please upload media under 50MB.'); return; }

    if (activeTab === 'image') {
      if (!file.type.startsWith('image/')) { setImageError('Please upload an image file (jpg, png, webp)'); return; }
      if (imagePreview) URL.revokeObjectURL(imagePreview);
      const url = URL.createObjectURL(file);
      setImageFile(file); setImagePreview(url); setImageResult(null); setImageError(null);
      runImageAnalysis(file);
    } else if (activeTab === 'audio') {
      if (!file.type.startsWith('audio/')) { setAudioError('Please upload an audio file (mp3, wav)'); return; }
      if (audioPreview) URL.revokeObjectURL(audioPreview);
      const url = URL.createObjectURL(file);
      setAudioFile(file); setAudioPreview(url); setAudioResult(null); setAudioError(null);
      runAudioAnalysis(file);
    } else {
      if (file.type !== 'video/mp4' && !file.name.toLowerCase().endsWith('.mp4')) { setVideoError('Please upload an MP4 file'); return; }
      if (videoPreview) URL.revokeObjectURL(videoPreview);
      const url = URL.createObjectURL(file);
      setVideoFile(file); setVideoPreview(url); setVideoResult(null); setVideoError(null);
      runVideoAnalysis(file);
    }
  }

  function onDragOver(e) {
    e.preventDefault();
    if (activeTab === 'image') setImageDragOver(true);
    else if (activeTab === 'audio') setAudioDragOver(true);
    else setVideoDragOver(true);
  }
  function onDragLeave() { setImageDragOver(false); setAudioDragOver(false); setVideoDragOver(false); }
  function onDrop(e) {
    e.preventDefault();
    setImageDragOver(false); setAudioDragOver(false); setVideoDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFileSelect(file);
  }

  const isAnalyzing  = activeTab === 'image' ? imageLoading : activeTab === 'audio' ? audioLoading : videoLoading;
  const currentFile  = activeTab === 'image' ? imageFile    : activeTab === 'audio' ? audioFile    : videoFile;
  const currentPreview = activeTab === 'image' ? imagePreview : activeTab === 'audio' ? audioPreview : videoPreview;
  const currentResult  = activeTab === 'image' ? imageResult  : activeTab === 'audio' ? audioResult  : videoResult;
  const currentError   = activeTab === 'image' ? imageError   : activeTab === 'audio' ? audioError   : videoError;
  const currentDragOver = activeTab === 'image' ? imageDragOver : activeTab === 'audio' ? audioDragOver : videoDragOver;

  const disclosureData = (() => {
    if (!currentResult) return null;
    if (activeTab === 'video') return currentResult;
    if (activeTab === 'image') { const { verdict, confidence } = deriveImageVerdict(currentResult); return { is_synthetic: verdict === 'AI_GENERATED', confidence }; }
    const { verdict, confidence } = deriveAudioVerdict(currentResult);
    return { is_synthetic: verdict === 'AI_GENERATED', confidence };
  })();

  return (
    <>
      <nav className="bg-gray-950 border-b border-slate-800 px-8 py-3 flex items-center gap-1 shrink-0">
        <span className="text-xs font-mono text-slate-600 uppercase tracking-widest mr-4">EU AI Toolkit</span>
        <button className="text-sm font-medium px-3 py-1.5 rounded transition-colors bg-slate-800 text-gray-100">
          Verification Portal
        </button>
      </nav>

      <div className="min-h-screen bg-gray-950 p-8 flex flex-col items-center font-sans">
        <h1 className="text-3xl font-bold text-gray-100 mb-2 tracking-wide">EU AI Act: Verification Portal</h1>

        {/* Pipeline Status */}
        <div className="mb-4 w-full max-w-3xl bg-slate-900 border border-slate-700 rounded-lg p-4 flex gap-3">
          <div className="bg-slate-800 border border-slate-700 rounded-lg px-4 py-2 flex-1">
            <p className="text-xs text-gray-500 uppercase tracking-wider">Pipeline</p>
            <p className="text-sm font-bold font-mono mt-0.5 text-blue-400">Quad-Expert Ensemble</p>
          </div>
          <div className="bg-slate-800 border border-slate-700 rounded-lg px-4 py-2 flex-1">
            <p className="text-xs text-gray-500 uppercase tracking-wider">Verdict Threshold</p>
            <p className="text-sm font-bold font-mono mt-0.5 text-yellow-400">45%</p>
          </div>
          <div className="bg-slate-800 border border-slate-700 rounded-lg px-4 py-2 flex-1">
            <p className="text-xs text-gray-500 uppercase tracking-wider">Claude Fallback</p>
            <p className="text-sm font-bold font-mono mt-0.5 text-green-400 flex items-center gap-1.5">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />
              Active
            </p>
          </div>
        </div>

        {/* Tab Bar */}
        <div className="mb-4 w-full max-w-3xl flex gap-1 bg-slate-900 border border-slate-700 p-1 rounded-lg">
          {TABS.map(tab => (
            <button
              key={tab}
              onClick={() => switchTab(tab)}
              className={`flex-1 text-sm font-medium px-3 py-1.5 rounded transition-colors ${activeTab === tab ? 'bg-slate-800 text-gray-100' : 'text-gray-500 hover:text-gray-300'}`}
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>

        {/* Media Viewer */}
        <div
          className={`relative w-full max-w-3xl aspect-video bg-gray-900 rounded-xl overflow-hidden shadow-2xl border flex flex-col items-center justify-center transition-all group ${currentDragOver ? 'border-blue-500' : 'border-gray-700'}`}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <input
            type="file"
            ref={fileInputRef}
            onChange={e => e.target.files[0] && handleFileSelect(e.target.files[0])}
            className="hidden"
            accept={TAB_ACCEPT[activeTab]}
          />

          {/* No file selected — click-to-upload */}
          {!currentFile && (
            <div
              onClick={() => fileInputRef.current.click()}
              className="w-full h-full flex flex-col items-center justify-center cursor-pointer hover:bg-gray-800 transition-colors"
            >
              <svg className="w-16 h-16 text-gray-500 mb-4 group-hover:text-blue-400 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
              </svg>
              <p className="text-gray-300 font-bold text-lg mb-1">Click or drag media to verify</p>
              <p className="text-gray-500 text-sm">{TAB_HINT[activeTab]} · up to 50MB</p>
            </div>
          )}

          {/* Media display (rendered behind the overlay while analyzing) */}
          {currentPreview && activeTab === 'image' && (
            <img src={currentPreview} alt="Upload" className="object-contain w-full h-full" />
          )}
          {currentPreview && activeTab === 'video' && (
            <video src={currentPreview} controls autoPlay muted className="object-contain w-full h-full" />
          )}
          {currentPreview && activeTab === 'audio' && (
            <div className="flex items-center justify-center w-full h-full bg-slate-800">
              <audio src={currentPreview} controls autoPlay className="w-3/4" />
            </div>
          )}

          {/* Analyzing overlay */}
          {isAnalyzing && (
            <div className="absolute inset-0 z-10 bg-gray-900/90 flex flex-col items-center justify-center">
              <svg className="animate-spin h-10 w-10 text-blue-500 mb-4" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
              <p className="text-blue-400 font-mono tracking-widest animate-pulse">Running Forensic Pipeline...</p>
            </div>
          )}

          {/* EU AI badge — shown only when done */}
          {!isAnalyzing && currentResult && <AiDisclosure complianceData={disclosureData} />}
        </div>

        {/* Error */}
        {currentError && (
          <div className="mt-4 w-full max-w-3xl p-3 bg-red-950/50 border border-red-800 rounded-lg text-sm text-red-400">
            {currentError}
          </div>
        )}

        {/* Forensic Results Panel */}
        {!isAnalyzing && currentResult && (
          <div className="mt-6 w-full max-w-3xl bg-slate-900 border border-slate-700 rounded-lg p-6 shadow-lg">
            <h3 className="text-xl font-bold text-gray-100 mb-4 border-b border-slate-700 pb-2">Forensic Analysis Report</h3>

            <div className="flex gap-4 mb-2">
              <div className="bg-slate-800 p-3 rounded flex-1 border border-slate-600">
                <p className="text-xs text-gray-400 uppercase tracking-wider">Final Threat Level</p>
                <p className={`text-2xl font-bold ${disclosureData?.is_synthetic ? 'text-red-400' : 'text-green-400'}`}>
                  {((disclosureData?.confidence || 0) * 100).toFixed(1)}%
                </p>
              </div>
              {activeTab === 'video' && currentResult.pipeline && (
                <div className="bg-slate-800 p-3 rounded flex-1 border border-slate-600">
                  <p className="text-xs text-gray-400 uppercase tracking-wider">Detection Pipeline</p>
                  <p className="text-lg font-bold text-blue-400 tracking-wide">{currentResult.pipeline}</p>
                </div>
              )}
            </div>

            {activeTab === 'video'
              ? <VideoVerdictPanel result={currentResult} />
              : <VerdictPanel result={currentResult} mode={activeTab} />
            }
          </div>
        )}

        <ProvenanceManifest complianceData={currentResult} />
      </div>
    </>
  );
}

export default App;
