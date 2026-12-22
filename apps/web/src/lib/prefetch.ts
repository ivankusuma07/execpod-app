/**
 * Routes whose client bundles are heavy (wallet libraries, Zod, viem). Links to them are not
 * prefetched from the viewport, so the landing page does not download ~400 KB it may never use;
 * they load on click instead.
 */
const HEAVY = ["/playground", "/explorer", "/receipts"];

export const prefetchFor = (href: string): false | undefined =>
  HEAVY.some((p) => href === p || href.startsWith(`${p}/`) || href.startsWith(`${p}?`)) ? false : undefined;
