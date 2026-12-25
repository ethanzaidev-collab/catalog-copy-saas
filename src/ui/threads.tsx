"use client";

/**
 * The thread itself: from a statement in the copy, over the gap, to its row on the tag. A statement no row backs
 * has a loose end. It only draws what the page already says in words and numbers, so it is hidden from readers.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

interface Line {
  key: string;
  d: string;
  loose: boolean;
}

const round = (value: number) => Math.round(value * 10) / 10;

/** Reads the places from the page: rows of the tag carry data-row, statements data-thread with the id of their row. */
function linesIn(box: HTMLElement, all: boolean): Line[] {
  const frame = box.getBoundingClientRect();
  const lines: Line[] = [];
  const begun = new Set<Element>();
  for (const word of box.querySelectorAll<HTMLElement>("[data-thread]")) {
    const field = word.dataset.thread!;
    const line = word.closest("[data-line]");
    const place = word.getClientRects()[0];
    const sheet = word.closest("[data-sheet]")?.getBoundingClientRect();
    const tag = box.querySelector("[data-tag]")?.getBoundingClientRect();
    if (!line || !place || !sheet || !tag || tag.right >= sheet.left) continue;
    const loose = field === "";
    // One loose end per line is enough to see that something hangs in the air.
    if (loose ? begun.has(line) : !all && word.dataset.lit !== "true") continue;
    if (loose) begun.add(line);

    // The line under the words: 5 px below the baseline, which lies above the bottom of the letters' box.
    const y = round(place.bottom - 0.193 * place.height + 5.75 - frame.top);
    const start = round(place.left - frame.left);
    const edge = round(sheet.left - frame.left);
    const gap = edge - (tag.right - frame.left);
    if (loose) {
      const end = round(edge - gap * 0.5);
      // Further into a line it dips a little, so that it does not cover the thread of a statement before it.
      const dips = place.left - line.getBoundingClientRect().left > 20;
      const low = dips ? y + 4 : y;
      const dip = dips ? `C${start - 6} ${y} ${start - 6} ${low} ${start - 12} ${low}` : "";
      lines.push({ key: `loose ${lines.length}`, loose, d: `M${start} ${y}${dip}H${edge}C${round(edge - gap * 0.3)} ${low} ${end} ${low - 2} ${end} ${low + 14}` });
      continue;
    }
    const row = box.querySelector(`[data-row="${CSS.escape(field)}"]`)?.getBoundingClientRect();
    if (!row) continue;
    const from = round(row.right - frame.left);
    const height = round(row.top + row.height / 2 - frame.top);
    lines.push({ key: `${field} ${lines.length}`, loose, d: `M${from} ${height}C${round(from + gap * 0.6)} ${height} ${round(edge - gap * 0.6)} ${y} ${edge} ${y}H${start}` });
  }
  return lines;
}

/** Draws the threads of what is pointed at; with "all", every thread at once. */
export function Threads({ lit, all = false, className = "", children }: { lit?: string | undefined; all?: boolean; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = linesIn(element, all);
        setLines((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
      });
    };
    draw();
    void document.fonts.ready.then(draw);
    const size = new ResizeObserver(draw);
    size.observe(element);
    // The tag stays in view while the copy scrolls, so the distance between them changes.
    addEventListener("scroll", draw, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      removeEventListener("scroll", draw);
    };
  }, [lit, all, children]);

  return (
    <div ref={box} className={`relative ${className}`}>
      {children}
      <svg aria-hidden="true" className="threads">
        {lines.map((line) => (
          <path key={line.key} d={line.d} {...(line.loose ? { className: "loose" } : { pathLength: 1 })} />
        ))}
      </svg>
    </div>
  );
}
