import type { MetadataRoute } from "next";
import { env } from "@/lib/env";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: ["/receipts/"] },
      // Link previews need the receipt page and its card image. These bots do not feed search results,
      // and the page itself is marked noindex.
      {
        userAgent: [
          "Twitterbot",
          "facebookexternalhit",
          "TelegramBot",
          "Discordbot",
          "Slackbot-LinkExpanding",
          "LinkedInBot",
        ],
        allow: "/",
      },
    ],
    sitemap: `${env.siteUrl}/sitemap.xml`,
  };
}
