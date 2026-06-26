import React from 'react';

export default function AiDisclosure({ complianceData }) {
  // SAFETY CHECK: Ensure data exists
  if (!complianceData) return null;

  // Only render the warning badge if the C# backend flagged it as synthetic
  if (complianceData.is_synthetic) {
    return (
      <div className="absolute top-4 right-4 z-50 bg-black/90 text-white font-sans px-3 py-1 rounded shadow-2xl flex items-center gap-2 border-2 border-red-500/50 backdrop-blur-sm">
        <span className="font-extrabold tracking-widest text-lg text-red-500 animate-pulse">AI</span>
        <span className="text-xs uppercase tracking-wider font-bold border-l border-white/40 pl-2">
          Generated Media
        </span>
      </div>
    );
  }

  // If it's authentic, show a green badge
  return (
    <div className="absolute top-4 right-4 z-50 bg-black/90 text-white font-sans px-3 py-1 rounded shadow-2xl flex items-center gap-2 border-2 border-green-500/50 backdrop-blur-sm">
        <span className="font-extrabold tracking-widest text-lg text-green-500">REAL</span>
        <span className="text-xs uppercase tracking-wider font-bold border-l border-white/40 pl-2 text-gray-300">
          Authentic Media
        </span>
    </div>
  );
}