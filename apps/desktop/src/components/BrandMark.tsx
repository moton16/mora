interface BrandMarkProps {
  size?: number;
}

/**
 * Quiet M-cadence brand mark ("Mora · 词拍"): three vertical beat stems with a nested
 * resting dot on the baseline, rendered in monochrome `currentColor` for adaptive contrast.
 */
export function BrandMark({ size = 22 }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="mora-brand-svg"
    >
      <rect x="4.3" y="4.5" width="3.6" height="15" rx="1.8" fill="currentColor" />
      <rect x="10.2" y="4.5" width="3.6" height="9.4" rx="1.8" fill="currentColor" />
      <circle cx="12" cy="17.65" r="1.85" fill="currentColor" opacity="0.52" />
      <rect x="16.1" y="4.5" width="3.6" height="15" rx="1.8" fill="currentColor" />
    </svg>
  );
}
