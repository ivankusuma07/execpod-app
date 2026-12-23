import type { ReactNode } from "react";

export function SectionHeader({
  eyebrow,
  title,
  lead,
  id,
}: {
  eyebrow: string;
  title: ReactNode;
  lead?: ReactNode;
  id?: string;
}) {
  return (
    <div className="reveal mb-12 flex flex-wrap items-end justify-between gap-6">
      <div>
        <div className="eyebrow mb-3.5">{eyebrow}</div>
        <h2 id={id} className="h-display m-0 max-w-[640px] text-[clamp(30px,3.4vw,44px)] leading-[1.08]">
          {title}
        </h2>
      </div>
      {lead ? <p className="m-0 max-w-[400px] text-[15px] leading-relaxed text-muted">{lead}</p> : null}
    </div>
  );
}

export function PageIntro({
  eyebrow,
  title,
  lead,
  aside,
}: {
  eyebrow: string;
  title: ReactNode;
  lead?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="mx-auto flex max-w-[1240px] flex-wrap items-end justify-between gap-6 px-6 pt-14 pb-8">
      <div className="min-w-0 max-w-[680px]">
        <div className="eyebrow mb-3.5">{eyebrow}</div>
        <h1 className="h-display m-0 mb-3 text-[clamp(36px,4vw,52px)] leading-[1.05]">{title}</h1>
        {lead ? <p className="m-0 text-[17px] leading-relaxed text-muted">{lead}</p> : null}
      </div>
      {aside ? <div className="flex flex-wrap items-center gap-2.5">{aside}</div> : null}
    </section>
  );
}
