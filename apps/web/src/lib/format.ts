/** Display helpers. Amounts arrive from the API already formatted from base units (formatUnits(x, 6)). */

export const shortHex = (h: string, head = 6, tail = 4) =>
  h.length <= head + tail + 1 ? h : `${h.slice(0, head)}…${h.slice(-tail)}`;

const nf = new Intl.NumberFormat("en-US");
export const formatInt = (n: number) => nf.format(n);

export function formatSeconds(n: number) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: n < 100 ? 1 : 0 }).format(n);
}

/** USDG strings keep their exact digits; pad to at least `min` decimals for column alignment. */
export function padUsdg(v: string, min = 4) {
  const [i, f = ""] = v.split(".");
  return `${i}.${f.padEnd(min, "0")}`;
}

export function timeAgo(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Elapsed time, e.g. "45 s" or "6 min 12 s". */
export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Hour and minute in the viewer's own time zone. */
export const localTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function utcTime(iso: string) {
  const d = new Date(iso);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)} UTC`;
}
