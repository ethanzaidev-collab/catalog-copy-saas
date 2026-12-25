/**
 * The offline stand-in for a model. It fills sentence patterns from the product data, so the whole product
 * runs without a key, and the same product always gets the same copy.
 *
 * It also misbehaves on purpose: for about one product in nine it adds a claim the data does not back, the way
 * a model does. Half of those are corrected on the rewrite, the other half insist and end up with a person.
 * The interface says so wherever offline copy is shown.
 */
import { createHash } from "node:crypto";
import { valueKind } from "../gate/text";
import { categoryKey } from "../gate/rules";
import { lengthOf, type Channel, type Copy, type Field, type ProductFacts, type Segment, type Voice } from "../types";
import type { Writer, WriteRequest } from "./types";

const PLANTED: Record<string, string[]> = {
  drinkware: ["Keeps drinks cold for 24 hours.", "Made of BPA-free material.", "Completely leak-proof."],
  bags: ["Fully waterproof.", "Made of genuine leather.", "Comes with a lifetime warranty."],
  lighting: ["Uses energy-saving LED technology.", "CE certified.", "Flicker-free for your eyes."],
  bedding: ["Made of certified organic cotton.", "Hypoallergenic.", "Keeps you cool all night."],
  kitchen: ["Dishwasher safe and rust-proof.", "Has a non-stick coating.", "Oven safe to 250 °C."],
  stationery: ["Made of 100% recycled paper.", "The best notebook you will own.", "Acid-free, bleed-proof pages."],
  candles: ["Burns for 80 hours.", "All natural and non-toxic.", "Relieves stress after a long day."],
  skincare: ["Dermatologist tested.", "Reduces wrinkles in 7 days.", "Suitable for sensitive skin."],
  toys: ["Safety tested to EN 71.", "Develops fine motor skills.", "Non-toxic paint, safe for babies."],
  outdoor: ["Waterproof to 5000 mm.", "Withstands extreme cold.", "Sets up in 60 seconds."],
};
const PLANTED_ANYWHERE = ["Customers love it.", "Our best seller.", "Rated 4.9 stars."];

const OPENERS: Record<Voice["tone"], string[]> = {
  plain: ["The {name} is made for everyday use.", "The {name} is a simple choice for every day.", "A practical piece for the home: the {name}."],
  warm: ["Meet the {name}, a good friend for slow mornings.", "The {name} brings a warm touch to your day.", "Make room for the {name}."],
  crisp: ["{name}. Simple and ready to use.", "The {name}: no extras, just what you need.", "{name}. Good looking and straightforward."],
};
const FILLERS = ["A simple shape that suits many rooms.", "Easy to place, easy to like.", "A thoughtful gift for a friend."];

/** A stable number from 0 to 1 for this product and purpose. */
function draw(facts: ProductFacts, purpose: string): number {
  return createHash("sha256").update(`${facts.sku}|${facts.name}|${purpose}`).digest().readUInt32BE(0) / 2 ** 32;
}
const choose = <T>(list: T[], at: number): T => list[Math.min(list.length - 1, Math.floor(at * list.length))]!;

const lowerFirst = (text: string) => (/^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text);
const upperFirst = (text: string) => (text ? text[0]!.toUpperCase() + text.slice(1) : text);

function sentence(field: Field): string {
  const label = field.label.toLowerCase();
  const { value } = field;
  switch (valueKind(value)) {
    case "yes":
      return `${upperFirst(label)}.`;
    case "no":
      return "";
    case "text":
      break;
  }
  if (label === "material") return `Made of ${lowerFirst(value)}.`;
  if (label === "capacity" && /\d\s?(?:ml|l|fl oz)\b/i.test(value)) return `Holds ${value}.`;
  if (label === "height") return `${value} tall.`;
  if (label === "width") return `${value} wide.`;
  if (label === "weight") return `Weighs ${value}.`;
  if (label === "origin") return `Made in ${value}.`;
  if (label === "lid") return `Comes with a lid in ${lowerFirst(value)}.`;
  return `${field.label}: ${value}.`;
}

function planted(facts: ProductFacts, rewrite: boolean): string | undefined {
  if (draw(facts, "misbehave") >= 0.11) return undefined;
  if (rewrite && draw(facts, "insist") < 0.5) return undefined;
  const key = categoryKey(facts.category);
  const list = [...((key && PLANTED[key]) || []), ...PLANTED_ANYWHERE];
  return choose(list, draw(facts, "which"));
}

function write({ facts, channel, voice, problems }: WriteRequest): Copy {
  const name = facts.fields.find((field) => field.label === "Name")!;
  const details = facts.fields.filter((field) => field.kind === "structured" && field.label !== "Name" && field.label !== "Category");
  const avoided = (text: string) =>
    [...voice.avoid, ...channel.bannedTerms].some((term) => text.toLowerCase().includes(term.toLowerCase()));

  const title = titleFor(name, details, channel);

  const bullets: Segment[] = [];
  const rest: Segment[] = [];
  for (const field of details) {
    const text = sentence(field);
    if (!text || avoided(text)) continue;
    const segment = { text, sources: [field.id] };
    if (bullets.length < channel.bullets.max && lengthOf(text) <= channel.bullets.maxLength) bullets.push(segment);
    else rest.push(segment);
  }
  for (const filler of FILLERS) {
    if (bullets.length >= channel.bullets.min) break;
    if (!avoided(filler)) bullets.push({ text: filler, sources: [] });
  }

  const opener = choose(OPENERS[voice.tone], draw(facts, `opener ${channel.id}`)).replace("{name}", name.value);
  const denied = details
    .filter((field) => valueKind(field.value) === "no" && /(?:safe|resistant|proof)$/i.test(field.label))
    .map((field) => ({ text: `Not ${field.label.toLowerCase()}.`, sources: [field.id] }));

  const claim = planted(facts, problems !== undefined);
  const description: Segment[] = [];
  const room = () => channel.description.max - lengthOf(description.map((segment) => segment.text).join(" "));
  for (const segment of [
    { text: upperFirst(opener), sources: [name.id] },
    ...(claim ? [{ text: claim, sources: details[0] ? [details[0].id] : [name.id] }] : []),
    ...rest,
    ...denied,
  ]) {
    if (lengthOf(segment.text) + 1 <= room()) description.push(segment);
  }
  if (description.length === 0) description.push({ text: "For every day.", sources: [] });

  return { title, bullets, description };
}

function titleFor(name: Field, details: Field[], channel: Channel): Segment {
  const segment: Segment = { text: name.value, sources: [name.id] };
  for (const label of ["Color", "Material", "Capacity", "Size", "Scent", "Format"]) {
    const field = details.find((item) => item.label === label);
    if (!field || valueKind(field.value) !== "text") continue;
    const longer = `${segment.text}, ${lowerFirst(field.value)}`;
    if (lengthOf(longer) <= channel.title.max) {
      segment.text = longer;
      segment.sources.push(field.id);
    }
  }
  if (lengthOf(segment.text) > channel.title.max) {
    const words = segment.text.split(" ");
    while (words.length > 1 && lengthOf(words.join(" ")) > channel.title.max) words.pop();
    segment.text = words.join(" ").replace(/[,\s]+$/, "");
  }
  return segment;
}

export const offlineWriter: Writer = {
  provider: "offline",
  model: "offline stand-in",
  write: async (request) => write(request),
};
