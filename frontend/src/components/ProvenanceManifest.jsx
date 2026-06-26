import React from 'react';

export default function ProvenanceManifest({ complianceData }) {
  if (!complianceData) return null;

  const handleDownload = () => {
    const jsonString = JSON.stringify(complianceData, null, 2);
    const blob = new Blob([jsonString], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement('a');
    link.href = url;
    
    // Naming the file dynamically using the current timestamp
    link.download = `eu-provenance-manifest-${Date.now()}.json`;
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mt-8 mb-12 w-full max-w-3xl bg-gray-900 border border-gray-700 rounded-lg p-5 flex flex-col sm:flex-row justify-between items-center shadow-lg">
      <div className="mb-4 sm:mb-0">
        <h3 className="text-gray-200 font-bold text-lg">Machine-Readable Provenance</h3>
        <p className="text-gray-400 text-sm">Download the raw cryptographic verification manifest.</p>
      </div>
      
      <button 
        onClick={handleDownload}
        className="bg-slate-700 hover:bg-slate-600 text-blue-400 border border-blue-500/50 hover:border-blue-400 font-bold py-2 px-4 rounded transition-all flex items-center gap-2"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
        </svg>
        Download JSON
      </button>
    </div>
  );
}