interface BrandMarkProps {
  size?: number;
}

/**
 * Minimal geometric beat mark ("Mora"): a crisp vertical pulse stem + quiet rest dot.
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
      <rect x="4" y="4" width="5.5" height="16" rx="2.75" fill="currentColor" />
      <circle cx="16.5" cy="15.5" r="3.5" fill="currentColor" opacity="0.52" />
    </svg>
  );
}
