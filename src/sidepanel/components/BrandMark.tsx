interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Bespoke Jumavoy geometric 'J' stem + directional terracotta compass wedge.
 */
export function BrandMark({ size = 24, className = '' }: BrandMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      width={size}
      height={size}
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="4"
        y="4"
        width="120"
        height="120"
        rx="28"
        fill="#F7F6F2"
        stroke="#DFDBD2"
        strokeWidth="4"
      />
      <path
        d="M78 28H92V76C92 92.5685 78.5685 106 62 106H56C43.8497 106 34 96.1503 34 84V78H48V84C48 88.4183 51.5817 92 56 92H62C70.8366 92 78 84.8366 78 76V28Z"
        fill="#1C1D20"
      />
      <path d="M34 32L66 44L51 51L44 66L34 32Z" fill="#C8553D" />
    </svg>
  );
}
