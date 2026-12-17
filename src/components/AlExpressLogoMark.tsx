import React from 'react';

interface AlExpressLogoMarkProps {
  className?: string;
  withBadge?: boolean;
  title?: string;
}

/**
 * Renders the exact AlExpressVE "A" logo mark used across the app for notifications and alerts.
 */
export const AlExpressLogoMark: React.FC<AlExpressLogoMarkProps> = ({
  className = 'w-9 h-9',
  withBadge = true,
  title = 'AlExpressVE',
}) => {
  const logoImg = (
    <img
      src="./assets/aistudio/favicon_36039323.jpeg"
      alt={title}
      className={
        withBadge
          ? 'w-full h-full object-cover select-none'
          : `${className} object-cover rounded-lg select-none`
      }
    />
  );

  if (!withBadge) return logoImg;

  return (
    <span
      className={`${className} inline-flex items-center justify-center rounded-xl bg-[#D90036] border border-white/25 shadow-xs overflow-hidden shrink-0 select-none`}
      aria-label={title}
    >
      {logoImg}
    </span>
  );
};
