// The Hostlens mark: a lens with a pulse line through it, on a blue tile. The same drawing is the favicon
// (public/favicon.svg).
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 56 56" role="img" aria-label="Hostlens">
      <rect x="2" y="2" width="52" height="52" rx="12" fill="#185FA5" />
      <circle cx="25" cy="25" r="13" fill="none" stroke="#E6F1FB" strokeWidth="3.5" />
      <line x1="34.5" y1="34.5" x2="44" y2="44" stroke="#E6F1FB" strokeWidth="4" strokeLinecap="round" />
      <polyline points="14,26 19,26 22,20 26,31 29,24 36,24" fill="none" stroke="#9FE1CB" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
