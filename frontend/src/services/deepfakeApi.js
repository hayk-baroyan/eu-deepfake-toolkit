const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000';
const GATEWAY_URL = 'http://localhost:5262';

export async function analyzeImage(file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(`${API_URL}/analyze`, { method: 'POST', body: fd });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function analyzeAudio(file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(`${API_URL}/analyze-audio`, { method: 'POST', body: fd });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function analyzeVideo(file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(`${GATEWAY_URL}/api/verification/upload`, { method: 'POST', body: fd });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}
