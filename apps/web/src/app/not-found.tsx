import { Footer } from "@/components/site/footer";
import { Header } from "@/components/site/header";
import { LinkButton } from "@/components/ui/button";

export default function NotFound() {
  return (
    <>
      <Header />
      <main id="main" className="mx-auto min-h-[60vh] max-w-[1240px] px-6 pt-24 pb-32">
        <div className="eyebrow mb-3.5">404</div>
        <h1 className="h-display m-0 mb-4 text-[clamp(36px,4vw,52px)]">This page does not exist.</h1>
        <p className="m-0 mb-8 max-w-[520px] text-muted">
          Looking for a job? Receipt pages live at /receipts/&lt;job_id&gt;, and the explorer lists every
          on-chain receipt.
        </p>
        <div className="flex flex-wrap gap-3">
          <LinkButton href="/explorer">Receipt Explorer</LinkButton>
          <LinkButton href="/" variant="ghost">
            Home
          </LinkButton>
        </div>
      </main>
      <Footer />
    </>
  );
}
