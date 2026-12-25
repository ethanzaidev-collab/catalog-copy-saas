/** The idea of the product in one picture: the real check, run on one invented product. */
import { checkCopy } from "@/core/gate/check";
import { CHANNELS } from "@/core/channels";
import { DEFAULT_VOICE, type Copy, type ProductFacts } from "@/core/types";
import { Marked, Tag } from "./copy";

const FACTS: ProductFacts = {
  sku: "DRI-1003",
  name: "Cove Bottle",
  category: "Drinkware",
  fields: [
    { id: "f1", label: "Name", value: "Cove Bottle", kind: "structured" },
    { id: "f2", label: "Category", value: "Drinkware", kind: "structured" },
    { id: "f3", label: "Material", value: "Stainless steel", kind: "structured" },
    { id: "f4", label: "Lid", value: "Cork", kind: "structured" },
    { id: "f5", label: "Capacity", value: "750 ml", kind: "structured" },
    { id: "f6", label: "Dishwasher safe", value: "No", kind: "structured" },
  ],
};
const TEXT = "The Cove Bottle holds 750 ml. Made of stainless steel with a cork lid. Dishwasher safe. Keeps drinks cold for 24 hours.";
const COPY: Copy = { title: { text: "Cove Bottle", sources: ["f1"] }, bullets: [], description: [{ text: TEXT, sources: [] }] };

export function SampleTag() {
  const report = checkCopy(COPY, FACTS, CHANNELS[0]!, DEFAULT_VOICE);
  const marks = report.segments.find((part) => part.path === "description.0")!.marks;
  return (
    <figure className="grid gap-6 sm:grid-cols-[1fr_1.1fr] sm:items-center">
      <Tag facts={FACTS} used={new Set(marks.flatMap((mark) => (mark.status === "supported" ? [mark.field] : [])))} />
      <div>
        <p className="text-xl leading-[1.75]">
          <Marked text={TEXT} marks={marks} facts={FACTS} />
        </p>
        <figcaption className="hint mt-4">
          The small numbers point to rows of the tag. A broken red line marks what the tag does not say.
        </figcaption>
      </div>
    </figure>
  );
}
