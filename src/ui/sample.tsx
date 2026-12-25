/** The idea of the product in one picture: the real check, run on one invented product. */
import { checkCopy } from "@/core/gate/check";
import { CHANNELS } from "@/core/channels";
import { DEFAULT_VOICE, type Copy, type ProductFacts, type SegmentPath } from "@/core/types";
import { Marked, Tag } from "./copy";
import { Threads } from "./threads";

const FACTS: ProductFacts = {
  sku: "DRI-1003",
  name: "Cove Bottle",
  category: "Drinkware",
  fields: [
    { id: "f1", label: "Name", value: "Cove Bottle", kind: "structured" },
    { id: "f2", label: "Material", value: "Stainless steel", kind: "structured" },
    { id: "f3", label: "Lid", value: "Cork", kind: "structured" },
    { id: "f4", label: "Capacity", value: "750 ml", kind: "structured" },
    { id: "f5", label: "Dishwasher safe", value: "No", kind: "structured" },
  ],
};
const TITLE = "The Cove Bottle";
const LINES = ["Holds 750 ml", "Made of stainless steel", "Cork lid", "Dishwasher safe", "Keeps drinks cold for 24 hours"];
const COPY: Copy = { title: { text: TITLE, sources: ["f1"] }, bullets: LINES.map((text) => ({ text, sources: [] })), description: [] };

export function SampleTag() {
  const report = checkCopy(COPY, FACTS, CHANNELS[0]!, DEFAULT_VOICE);
  const marks = new Map(report.segments.map((part) => [part.path, part.marks]));
  const used = new Set(report.segments.flatMap((part) => part.marks.flatMap((mark) => (mark.status === "supported" ? [mark.field] : []))));
  const statement = (path: SegmentPath, text: string) => <Marked text={text} marks={marks.get(path) ?? []} facts={FACTS} threaded />;
  return (
    <figure>
      <Threads all className="grid gap-8 sm:grid-cols-[17rem_1fr] sm:items-center sm:gap-24">
        <Tag facts={FACTS} used={used} />
        <div className="sheet px-7 py-7" data-sheet="">
          <p className="mb-3 text-2xl font-semibold [font-stretch:112%]" data-line="">
            {statement("title", TITLE)}
          </p>
          <ul className="grid gap-2 text-lg leading-[1.7]">
            {LINES.map((text, index) => (
              <li key={text} data-line="">
                {statement(`bullets.${index}`, text)}
              </li>
            ))}
          </ul>
        </div>
      </Threads>
      <figcaption className="hint mt-5 max-w-[60ch] sm:ml-[23rem]">Each statement hangs on a row of the tag. A loose red end marks what the tag does not say.</figcaption>
    </figure>
  );
}
