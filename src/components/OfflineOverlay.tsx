import React from 'react';
import { RefreshCw } from 'lucide-react';

export interface OfflineOverlayProps {
  visible: boolean;
  retrying?: boolean;
  onRetry: () => void;
}

export const OfflineOverlay: React.FC<OfflineOverlayProps> = ({
  visible,
  retrying = false,
  onRetry,
}) => {
  if (!visible) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="offline-overlay-title"
      aria-describedby="offline-overlay-desc"
      data-testid="offline-overlay"
      className="fixed inset-0 z-[9999] bg-[#D90036] text-white flex flex-col items-center justify-center p-6 select-none overflow-y-auto"
    >
      <div className="w-full max-w-sm flex flex-col items-center text-center">
        {/* Standalone AlExpress "A" logo mark + sad closed upside-down parenthesis mouth */}
        <svg
          viewBox="0 0 216 212"
          className="w-48 h-48 sm:w-56 sm:h-56 shrink-0 drop-shadow-sm"
          aria-hidden="true"
        >
          {/* Left peak of the "A" */}
          <path
            d="M 110 22 L 68 98 Q 108 72 138 42 L 122 54 L 110 22 Z"
            fill="#FFFFFF"
          />
          {/* Right lower leg of the "A" */}
          <path
            d="M 152 88 L 178 148 L 146 148 L 130 116 Q 143 102 152 88 Z"
            fill="#FFFFFF"
          />
          {/* Upper black swoosh ribbon */}
          <path
            d="M 52 126 Q 112 88 159 26 Q 134 78 68 124 L 44 134 Z"
            fill="#09090B"
          />
          {/* Center white swoosh ribbon */}
          <path
            d="M 38 148 Q 108 112 162 44 Q 132 104 66 148 Z"
            fill="#FFFFFF"
          />
          {/* Lower black swoosh ribbon */}
          <path
            d="M 78 148 Q 126 118 160 68 Q 138 116 102 148 Z"
            fill="#09090B"
          />

          {/* Closed sad mouth shaped like an upside-down parenthesis */}
          <path
            d="M 76 190 Q 108 162 140 190"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="8.5"
            strokeLinecap="round"
          />
        </svg>

        {/* Internet icon with X */}
        <div className="mt-5 mb-4 flex items-center justify-center" aria-hidden="true">
          <svg viewBox="0 0 84 68" className="w-16 h-14 text-white">
            {/* WiFi signal arcs */}
            <path
              d="M 10 24 C 28 7 56 7 74 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="5.5"
              strokeLinecap="round"
            />
            <path
              d="M 20 35 C 32 23 52 23 64 35"
              fill="none"
              stroke="currentColor"
              strokeWidth="5.5"
              strokeLinecap="round"
            />
            <path
              d="M 30 46 C 36.5 39.5 47.5 39.5 54 46"
              fill="none"
              stroke="currentColor"
              strokeWidth="5.5"
              strokeLinecap="round"
            />
            <circle cx="42" cy="56" r="4" fill="currentColor" />

            {/* Bold X mark indicating disconnected internet */}
            <circle cx="64" cy="49" r="14" fill="#9E0027" stroke="#FFFFFF" strokeWidth="3" />
            <path
              d="M 58.5 43.5 L 69.5 54.5 M 69.5 43.5 L 58.5 54.5"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          </svg>
        </div>

        <h1
          id="offline-overlay-title"
          className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-white text-balance"
        >
          Por favor reconéctate a internet
        </h1>

        <p
          id="offline-overlay-desc"
          className="mt-2.5 text-sm font-medium text-rose-100 leading-relaxed max-w-xs"
        >
          Llevas más de 15 segundos sin conexión. En cuanto vuelva el internet podrás continuar.
        </p>

        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="mt-7 min-h-[44px] px-6 py-3 rounded-xl bg-white hover:bg-rose-50 active:scale-[0.98] text-[#B8002E] text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-75"
        >
          <RefreshCw className={`w-4 h-4 ${retrying ? 'animate-spin' : ''}`} />
          {retrying ? 'Verificando conexión...' : 'Reintentar conexión'}
        </button>
      </div>
    </div>
  );
};
