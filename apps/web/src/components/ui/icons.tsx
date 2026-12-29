import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Download,
  type LucideIcon,
  Menu,
  Plus,
  Search,
  X,
} from "lucide-react";

/**
 * The site's icons, all from Lucide, with one place for their size and weight. All decorative (Lucide
 * sets aria-hidden): callers supply the accessible text.
 */
type P = { size?: number; className?: string };

const icon = (Lucide: LucideIcon, defaultSize: number, strokeWidth = 2) =>
  function Icon({ size = defaultSize, className }: P) {
    return <Lucide size={size} strokeWidth={strokeWidth} className={className} />;
  };

export const ExternalIcon = icon(ArrowUpRight, 14);
export const CopyIcon = icon(Copy, 14);
export const DownloadIcon = icon(Download, 14);
export const CheckIcon = icon(Check, 14, 2.5);
export const CrossIcon = icon(X, 14, 2.5);
export const ChevronIcon = icon(ChevronDown, 16);
export const SearchIcon = icon(Search, 16);
export const MenuIcon = icon(Menu, 18);
export const CloseIcon = icon(X, 18);
export const PlusIcon = icon(Plus, 14);
export const PrevIcon = icon(ArrowLeft, 14);
export const NextIcon = icon(ArrowRight, 14);

/** Not Lucide: it carries no brand logos. */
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
const mark = "mt-0.5 flex size-[18px] flex-none items-center justify-center rounded-full";
export const YesMark = () => (
  <span className={`${mark} bg-green text-ink`}>
    <Check size={12} strokeWidth={3} />
  </span>
);
export const NoMark = () => (
  <span className={`${mark} bg-wash text-muted`}>
    <X size={12} strokeWidth={2.5} />
  </span>
);
