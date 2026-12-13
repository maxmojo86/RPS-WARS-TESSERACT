import type { FactionId } from '../game/tuning';

interface FactionIconProps {
  faction: FactionId;
  className?: string;
}

export function FactionIcon({ faction, className = 'w-5 h-5' }: FactionIconProps) {
  if (faction === 'rock') {
    // Broad hexagonal monolith shield emblem
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <polygon
          points="12,2 21,7 21,17 12,22 3,17 3,7"
          fill="currentColor"
          fillOpacity="0.22"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <polygon
          points="12,6.5 16.8,9.2 16.8,14.8 12,17.5 7.2,14.8 7.2,9.2"
          fill="currentColor"
        />
      </svg>
    );
  }

  if (faction === 'paper') {
    // Flexible folded origami plane emblem
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <polygon
          points="12,2 21,12 12,22 3,12"
          fill="currentColor"
          fillOpacity="0.2"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M12 2L12 22M3 12L12 8.5L21 12"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Scissors: Sharp twin-prong X-blade emblem
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <path
        d="M5 4L19 20M19 4L5 20"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <polygon points="4,3 9,5.5 6.5,9" fill="currentColor" />
      <polygon points="20,3 17.5,9 15,5.5" fill="currentColor" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" />
    </svg>
  );
}
