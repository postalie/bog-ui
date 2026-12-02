export default function BogMark({ size = 40 }: { size?: number }) {
  return (
    <svg
      className="bog-mark"
      width={size}
      height={size}
      viewBox="0 0 40 40"
      aria-hidden
      focusable="false"
    >
      <rect x="0.5" y="0.5" width="39" height="39" rx="12" className="bog-mark-tile" />
      <path
        d="M13 9.5v21M13 21.5c0-4.2 2.9-6.8 6.6-6.8 3.9 0 6.9 3 6.9 7.2 0 4.3-3 7.3-6.9 7.3-3.7 0-6.6-2.6-6.6-7.7"
        className="bog-mark-glyph"
      />
      <circle cx="31.5" cy="8.5" r="3.2" className="bog-mark-dot" />
    </svg>
  );
}
