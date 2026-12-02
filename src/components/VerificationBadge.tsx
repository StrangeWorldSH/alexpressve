import React from 'react';

interface VerificationBadgeProps {
  verified: boolean;
  size?: 'sm' | 'md';
  showLabel?: boolean;
}

/**
 * Renders the AlExpressVE store verification check:
 * - Verified store: normal crisp check icon.
 * - Unverified store: exact same check icon visibly crossed out with diagonal strike lines ("tachado").
 */
export const VerificationBadge: React.FC<VerificationBadgeProps> = ({
  verified,
  size = 'sm',
  showLabel = true,
}) => {
  const iconDim = size === 'md' ? 'w-5 h-5' : 'w-4 h-4';

  return (
    <span
      title={verified ? 'Tienda verificada en AlExpressVE' : 'Tienda no verificada aún'}
      className={`inline-flex items-center gap-1.5 font-semibold whitespace-nowrap ${
        size === 'md' ? 'text-xs' : 'text-[11px]'
      } ${verified ? 'text-emerald-700' : 'text-slate-500'}`}
    >
      <span
        className={`relative inline-flex items-center justify-center rounded-full border ${
          size === 'md' ? 'p-1' : 'p-0.5'
        } ${
          verified
            ? 'bg-emerald-50 border-emerald-500 text-emerald-700'
            : 'bg-slate-100 border-slate-300 text-slate-400'
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className={iconDim}
        >
          {/* Check mark shape (identical for both states) */}
          <path
            d="M5 12.5L9.5 17L19 7.5"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Crossed-out diagonal strike lines for unverified stores */}
          {!verified && (
            <>
              <line
                x1="3.5"
                y1="3.5"
                x2="20.5"
                y2="20.5"
                stroke="#DC2626"
                strokeWidth="2.3"
                strokeLinecap="round"
              />
              <line
                x1="20.5"
                y1="3.5"
                x2="3.5"
                y2="20.5"
                stroke="#DC2626"
                strokeWidth="1.6"
                strokeLinecap="round"
                opacity="0.7"
              />
            </>
          )}
        </svg>
      </span>
      {showLabel && (
        <span>{verified ? 'Tienda verificada' : 'No verificada'}</span>
      )}
    </span>
  );
};
