/* Small inline icons. All decorative: callers supply the accessible text. */
type P = { size?: number; className?: string };

export const ExternalIcon = ({ size = 12, className }: P) => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className={className}>
    <path
      d="M4.5 2.5h5v5M9.5 2.5 3 9"
      stroke="currentColor"
      strokeWidth="1.4"
      fill="none"
      strokeLinecap="round"
    />
  </svg>
);

export const CopyIcon = ({ size = 13, className }: P) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={className}>
    <rect
      x="4.5"
      y="4.5"
      width="7.5"
      height="7.5"
      rx="1.5"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
    />
    <path
      d="M2 9.5V3a1 1 0 0 1 1-1h6.5"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinecap="round"
    />
  </svg>
);

export const CheckIcon = ({ size = 13, className }: P) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={className}>
    <path
      d="m3 7.4 2.6 2.6L11 4.4"
      stroke="currentColor"
      strokeWidth="1.7"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const CrossIcon = ({ size = 13, className }: P) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={className}>
    <path d="m4 4 6 6m0-6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const ChevronIcon = ({ size = 14, className }: P) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className={className}>
    <path
      d="m3.5 5.25 3.5 3.5 3.5-3.5"
      stroke="currentColor"
      strokeWidth="1.5"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const SearchIcon = ({ size = 16, className }: P) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className={className}>
    <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" fill="none" />
    <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const XLogo = ({ size = 15, className }: P) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    className={className}
  >
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

/** Comparison-table marks from the design reference. */
export const YesMark = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="mt-0.5 flex-none">
    <circle cx="9" cy="9" r="9" fill="#22C55E" />
    <path
      d="M5.3 9.3l2.4 2.4 5-5.2"
      stroke="#0B0F0C"
      strokeWidth="1.7"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
export const NoMark = () => (
  <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="mt-0.5 flex-none">
    <circle cx="9" cy="9" r="8.5" fill="#E8ECE5" />
    <path d="M6.2 6.2l5.6 5.6M11.8 6.2l-5.6 5.6" stroke="#5E665F" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
