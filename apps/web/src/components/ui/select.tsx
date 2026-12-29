"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { CheckIcon, ChevronIcon } from "./icons";
import { Dot } from "./pill";

export type SelectOption = { value: string; label?: string; dot?: "green" | "amber" | "red" | "neutral" };

const GAP = 6;
const EDGE = 8;
const MAX_HEIGHT = 288;
const TYPE_AHEAD_MS = 600;
const text = (o: SelectOption) => o.label ?? o.value;

/**
 * Select-only combobox (WAI-ARIA pattern) in the site's own style. Focus stays on the button. The list is
 * a manual popover: it sits in the top layer, so the clip-path of a Frame cannot cut it off.
 */
export function Select({
  id,
  label,
  value,
  options,
  onChange,
  prefix,
  className = "",
  describedBy,
}: {
  id: string;
  /** Accessible name of the button and the list. */
  label: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  /** Quiet text before the value, e.g. "Status". */
  prefix?: string;
  className?: string;
  describedBy?: string;
}) {
  const uid = useId();
  const listId = `${uid}-list`;
  const optionId = (i: number) => `${uid}-opt-${i}`;
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const selected = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const [active, setActive] = useState(selected);
  const current = options[selected];

  const show = (index = selected) => {
    setActive(index);
    setOpen(true);
    button.current?.focus(); // Safari does not focus a button on click
  };
  const choose = (i: number) => {
    setOpen(false);
    const o = options[i];
    if (o && o.value !== value) onChange(o.value);
  };

  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    el.showPopover?.();
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      if (r.bottom < 0 || r.top > window.innerHeight) return setOpen(false);
      el.style.minWidth = `${r.width}px`;
      el.style.maxHeight = `${MAX_HEIGHT}px`;
      const below = window.innerHeight - r.bottom - GAP - EDGE;
      const above = r.top - GAP - EDGE;
      const up = el.offsetHeight > below && above > below;
      el.style.maxHeight = `${Math.min(MAX_HEIGHT, up ? above : below)}px`;
      el.style.top = `${up ? r.top - GAP - el.offsetHeight : r.bottom + GAP}px`;
      const maxLeft = document.documentElement.clientWidth - el.offsetWidth - EDGE;
      el.style.left = `${Math.max(EDGE, Math.min(r.left, maxLeft))}px`;
    };
    place();
    const onScroll = (e: Event) => {
      if (e.target !== el) place();
    };
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!el.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey) return;
    const last = options.length - 1;
    const typing = typed.current.text !== "" && Date.now() - typed.current.at < TYPE_AHEAD_MS;
    if (e.key.length === 1 && !e.altKey && (e.key !== " " || typing)) {
      e.preventDefault();
      const search = (typing ? typed.current.text : "") + e.key.toLowerCase();
      typed.current = { text: search, at: Date.now() };
      const hit = options.findIndex((o) => text(o).toLowerCase().startsWith(search));
      if (hit >= 0) show(hit);
      else if (!open) show();
      return;
    }
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        show(e.key === "Home" ? 0 : last);
      }
      return;
    }
    const move: Record<string, number> = {
      ArrowDown: Math.min(active + 1, last),
      ArrowUp: Math.max(active - 1, 0),
      Home: 0,
      End: last,
    };
    if (e.key in move) {
      e.preventDefault();
      setActive(move[e.key]!);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "Tab") {
      choose(active);
    }
  };

  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? optionId(active) : undefined}
        aria-describedby={describedBy}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
        className={`inp mono flex cursor-pointer items-center justify-between gap-3 text-left ${
          open ? "!border-green-ink" : ""
        } ${className}`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {prefix ? <span className="text-muted">{prefix}</span> : null}
          {current?.dot ? <Dot tone={current.dot} /> : null}
          <span className="truncate">{current ? text(current) : value}</span>
        </span>
        <ChevronIcon
          className={`flex-none text-muted transition-transform duration-150 motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      {open ? (
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label={label}
          popover="manual"
          onPointerDown={(e) => e.preventDefault()} // keep focus on the button
          className="mono fixed inset-auto m-0 max-w-[calc(100vw-16px)] list-none overflow-y-auto rounded-lg border border-line-strong bg-surface p-1 text-sm text-ink shadow-[0_12px_32px_-8px_rgba(11,15,12,0.22)] motion-safe:animate-pop"
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={optionId(i)}
              role="option"
              aria-selected={i === selected}
              onPointerMove={() => setActive(i)}
              onClick={() => choose(i)}
              className={`flex min-h-10 cursor-pointer items-center justify-between gap-6 rounded-md px-3 py-2 ${
                i === active ? "bg-wash" : ""
              } ${i === selected ? "font-medium" : ""}`}
            >
              <span className="flex min-w-0 items-center gap-2 break-all">
                {o.dot ? <Dot tone={o.dot} /> : null}
                {text(o)}
              </span>
              <span className="w-3.5 flex-none text-green-ink">{i === selected ? <CheckIcon /> : null}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
