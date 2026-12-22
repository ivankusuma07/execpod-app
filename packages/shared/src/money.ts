/** USDG has 6 decimals. All on-chain and billing math uses integer base units (bigint). */
export const USDG_DECIMALS = 6;
const SCALE = 10n ** BigInt(USDG_DECIMALS);
const DECIMAL_RE = /^(0|[1-9]\d{0,11})(\.\d{1,6})?$/;

/** Parse a decimal USDG string ("0.50") into base units. Throws on anything ambiguous. */
export function parseUsdg(value: string): bigint {
  if (!DECIMAL_RE.test(value)) throw new Error(`Invalid USDG amount: ${JSON.stringify(value)}`);
  const dot = value.indexOf(".");
  const whole = dot === -1 ? value : value.slice(0, dot);
  const frac = dot === -1 ? "" : value.slice(dot);
  return BigInt(whole) * SCALE + BigInt((frac ?? "").slice(1).padEnd(USDG_DECIMALS, "0"));
}

export function isUsdgString(value: string): boolean {
  return DECIMAL_RE.test(value);
}

/** Format base units as a minimal decimal string: 24800n → "0.0248", 500000n → "0.5". */
export function formatUsdg(base: bigint): string {
  if (base < 0n) throw new Error("negative amount");
  const whole = base / SCALE;
  const frac = (base % SCALE).toString().padStart(USDG_DECIMALS, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/** Format with a fixed number of decimals (UI tables). Truncates, never rounds up. */
export function formatUsdgFixed(base: bigint, decimals = 4): string {
  const s = formatUsdg(base);
  const [w, f = ""] = s.split(".") as [string, string?];
  return decimals === 0 ? w : `${w}.${(f ?? "").padEnd(decimals, "0").slice(0, decimals)}`;
}
