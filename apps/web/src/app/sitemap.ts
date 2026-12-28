import type { MetadataRoute } from "next";
import { DOCS_NAV } from "@/lib/docs-nav";
import { env } from "@/lib/env";

export default function sitemap(): MetadataRoute.Sitemap {
  const paths = [
    "/",
    "/playground",
    "/explorer",
    "/terms",
    "/acceptable-use",
    ...DOCS_NAV.flatMap((g) => g.items.map((i) => i.href)),
  ];
  return paths.map((p) => ({ url: `${env.siteUrl}${p === "/" ? "" : p}`, changeFrequency: "weekly" }));
}
