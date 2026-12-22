import type { Metadata } from "next";
import { Playground } from "@/components/playground/playground";
import { LinkButton } from "@/components/ui/button";
import { Pill } from "@/components/ui/pill";
import { PageIntro } from "@/components/ui/section";

export const metadata: Metadata = {
  title: "Playground",
  description:
    "Quote ExecPod GPU jobs for free, copy cURL / SDK / MCP snippets, and run a paid job with a USDG cap.",
};

export default function PlaygroundPage() {
  return (
    <>
      <PageIntro
        eyebrow="PLAYGROUND"
        title="Quote, then run."
        lead="Pick a template and see the exact cost before anything is signed. Quoting is free and needs no wallet."
        aside={
          <>
            <Pill>Read-only until you connect</Pill>
            <LinkButton href="/docs/quickstart" variant="ghost" className="!min-h-10 !text-sm">
              MCP quickstart
            </LinkButton>
          </>
        }
      />
      <Playground />
    </>
  );
}
