export const DOCS_NAV = [
  {
    group: "Getting started",
    items: [
      { href: "/docs", label: "Overview" },
      { href: "/docs/quickstart", label: "Quickstart (MCP)" },
      { href: "/docs/sdk", label: "TypeScript SDK" },
    ],
  },
  {
    group: "Reference",
    items: [
      { href: "/docs/rest", label: "REST API" },
      { href: "/docs/billing", label: "Billing & charge policy" },
      { href: "/docs/receipts", label: "Receipts & verification" },
      { href: "/docs/contract", label: "Contract" },
      { href: "/docs/limits", label: "Limits" },
    ],
  },
] as const;
