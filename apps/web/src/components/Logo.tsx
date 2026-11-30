export function Logo({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="var(--c-ink)" />
      <path d="M18 44V20l28 24V20" fill="none" stroke="var(--c-surface)" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="18" cy="20" r="5" fill="var(--c-cobalt)" stroke="var(--c-surface)" strokeWidth="2.5" />
      <circle cx="46" cy="44" r="5" fill="var(--c-cobalt)" stroke="var(--c-surface)" strokeWidth="2.5" />
    </svg>
  );
}
