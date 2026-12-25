/** The copy a shop already shows, read from its product file. Shop exports hold HTML, so tags become line breaks. */
import { cleanText, sentences } from "../gate/text";
import type { Copy, Segment } from "../types";

export const COPY_LIMITS = { bullets: 20, sentences: 60 };

const ENTITIES = new Map(Object.entries({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", bull: "•", ndash: "–", mdash: "—", hellip: "…", times: "×", deg: "°" }));

/** Only for reading. What comes out is plain text, and it is shown as text. */
export function plainText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "\n")
    .replace(/<\/?(?:p|br|li|ul|ol|div|h[1-6]|tr|table)\b[^>]*>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|([a-z]{2,8}));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES.get(name.toLowerCase()) ?? whole;
      const code = decimal ? Number(decimal) : Number.parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
}

const segment = (text: string): Segment => ({ text, sources: [] });
const cleanList = (list: string[]) => list.map(cleanText).filter(Boolean);
/** Whatever is over the limit stays, joined to the last one: dropping text would hide it from the check. */
const capped = (list: string[], max: number) => (list.length <= max ? list : [...list.slice(0, max - 1), list.slice(max - 1).join(" ")]);

export function readCurrentCopy(cells: { title: string; bullets: string[]; description: string }): Copy | null {
  const title = cleanText(plainText(cells.title));
  const bullets = cleanList(cells.bullets.flatMap((cell) => plainText(cell).split(/[\r\n•|]+/)).map((line) => line.replace(/^\s*[-*–]\s+/, "")));
  const description = cleanList(sentences(plainText(cells.description)));
  if (!title && bullets.length === 0 && description.length === 0) return null;
  return {
    title: segment(title),
    bullets: capped(bullets, COPY_LIMITS.bullets).map(segment),
    description: capped(description, COPY_LIMITS.sentences).map(segment),
  };
}
