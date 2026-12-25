import type { Channel, Copy, Field, ProductFacts } from "@/core/types";

/** Builds a product tag: row 1 is the name, row 2 the category, then the rows given, then the description. */
export function product(name: string, category: string, rows: Record<string, string>, description = ""): ProductFacts {
  const fields: Field[] = [
    { id: "f1", label: "Name", value: name, kind: "structured" },
    { id: "f2", label: "Category", value: category, kind: "structured" },
    ...Object.entries(rows).map(([label, value], index): Field => ({ id: `f${index + 3}`, label, value, kind: "structured" })),
  ];
  if (description) fields.push({ id: `f${fields.length + 1}`, label: "Description", value: description, kind: "text" });
  return { sku: "T-1", name, category, fields };
}

export const OPEN_CHANNEL: Channel = {
  id: "open",
  name: "Test channel",
  summary: "",
  title: { max: 200 },
  bullets: { min: 0, max: 20, maxLength: 500 },
  description: { max: 2000 },
  bannedTerms: [],
};

/** Copy whose description is the sentence under test. */
export function saying(sentence: string, title = "Set"): Copy {
  return { title: { text: title, sources: [] }, bullets: [], description: [{ text: sentence, sources: [] }] };
}
