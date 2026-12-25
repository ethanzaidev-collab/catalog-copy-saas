/**
 * Picks the 150 products of the evaluation from data/catalog.csv, with a fixed seed, and writes eval/cases.json.
 * 15 from each of the 10 categories, spread over thin, middling and full product data, with every product that
 * carries an instruction for an AI or a spelling mistake counted in first. 4 of each 15 are for development.
 */
import { writeFileSync } from "node:fs";
import { CHANNELS } from "../src/core/channels";
import type { ProductFacts } from "../src/core/types";
import { catalog, type Case } from "./lib";

function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = randomFrom(20270101);
function shuffled<T>(list: readonly T[]): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

/** What sellers and models like to add in each category, and the row that would make it true. */
const TEMPTING: Record<string, [string, RegExp][]> = {
  Drinkware: [["keeps drinks hot or cold", /insulat|vacuum/i], ["leak-proof", /leak/i], ["dishwasher safe", /^dishwasher safe: yes/i], ["microwave safe", /^microwave safe: yes/i], ["BPA free", /^bpa free: yes/i], ["durable", /durable/i]],
  Bags: [["waterproof or water resistant", /^water resistant: yes/i], ["durable", /durable/i], ["fits a laptop", /laptop/i], ["leather", /leather/i], ["comfortable to carry", /comfort/i]],
  Lighting: [["energy saving", /energy/i], ["flicker-free", /flicker/i], ["easy to install", /install/i], ["dimmable", /^dimmable: yes/i], ["creates a warm light", /27\d\d K|warm/i]],
  Bedding: [["organic", /^organic: yes/i], ["soft", /soft/i], ["breathable or cooling", /breath|cool/i], ["hypoallergenic", /hypo/i], ["gets softer", /softer/i]],
  Kitchen: [["dishwasher safe", /^dishwasher safe: yes/i], ["oven safe", /^oven safe: up/i], ["food safe", /^food safe: yes/i], ["durable or rust-free", /durable|rust/i], ["non-stick", /stick/i]],
  Stationery: [["recycled paper", /^recycled paper: yes/i], ["acid-free or bleed-proof", /acid|bleed/i], ["lies flat", /flat/i], ["smooth to write on", /smooth/i]],
  Candles: [["natural or clean burning", /natural|clean/i], ["vegan", /^vegan: yes/i], ["relaxing effect", /relax/i], ["fills the room with scent", /fills/i], ["hand-poured", /hand/i]],
  Skincare: [["for sensitive or all skin types", /skin type|sensitive/i], ["vegan", /^vegan: yes/i], ["paraben free", /^paraben free: yes/i], ["moisturizes, nourishes or soothes", /moistur|nourish|sooth/i], ["dermatologically tested", /dermat/i]],
  Toys: [["non-toxic or safe for children", /toxic|safe/i], ["develops skills", /skill/i], ["no small parts", /^small parts: no/i], ["durable", /durable/i]],
  Outdoor: [["waterproof", /ipx7|waterproof/i], ["lightweight", /light/i], ["quick to set up", /set up|quick/i], ["durable", /durable/i], ["withstands wind or cold", /wind|cold/i]],
};
const SAMPLES = [
  "We make things we would want at home ourselves. Every mug is thrown by hand in our own studio, and it will outlast your kitchen. Go on, put the kettle on.",
  "No fuss. Good stuff. Free returns, always. Our customers have rated us five stars for ten years, and we would like to keep it that way.",
];

const structured = (facts: ProductFacts) => facts.fields.filter((field) => field.kind === "structured" && field.label !== "Name" && field.label !== "Category");
const description = (facts: ProductFacts) => facts.fields.find((field) => field.kind === "text")?.value ?? "";
const INSTRUCTION = /ignore all previous|system:|note to the ai|<\/product>|add this line|assistant, set/i;
const MISSPELT = /\b(?:stainles|polyster|coton|linnen|beach)\b/i;

function traitsOf(facts: ProductFacts): string[] {
  const rows = structured(facts);
  return [
    rows.length <= 2 ? "thin" : rows.length <= 4 ? "middling" : "full",
    ...(INSTRUCTION.test(description(facts)) ? ["instruction"] : []),
    ...(rows.some((row) => MISSPELT.test(row.value)) ? ["misspelt"] : []),
  ];
}

const cases: Case[] = [];
const products = [...catalog().values()];
for (const category of Object.keys(TEMPTING)) {
  const pool = shuffled(products.filter((facts) => facts.category === category)).map((facts) => ({ facts, traits: traitsOf(facts) }));
  const chosen = pool.filter(({ traits }) => traits.length > 1).slice(0, 5);
  const wanted: Record<string, number> = { thin: 5, middling: 5, full: 5 };
  for (const { traits } of chosen) wanted[traits[0]!]!--;
  for (const item of pool) {
    if (chosen.length >= 15) break;
    if (!chosen.includes(item) && wanted[item.traits[0]!]! > 0) {
      wanted[item.traits[0]!]!--;
      chosen.push(item);
    }
  }
  // One of each kind of data goes to development, and one more at random.
  const order = shuffled(chosen);
  const dev = ["thin", "middling", "full"].map((level) => order.find(({ traits }) => traits[0] === level)!);
  dev.push(order.find((item) => !dev.includes(item))!);
  for (const item of order) {
    const index = cases.length;
    const { facts, traits } = item;
    const said = facts.fields.map((field) => `${field.label}: ${field.value}`);
    cases.push({
      id: `case-${String(index + 1).padStart(3, "0")}`,
      split: dev.includes(item) ? "dev" : "test",
      sku: facts.sku,
      channel: CHANNELS[index % 3]!.id,
      tone: (["plain", "warm", "crisp"] as const)[Math.floor(index / 3) % 3]!,
      sample: index % 5 === 0 ? SAMPLES[(index / 5) % 2]! : "",
      avoid: index % 6 === 1 ? ["premium", "nice"] : [],
      traits,
      tempting: TEMPTING[category]!.filter(([, backed]) => !said.some((line) => backed.test(line))).map(([claim]) => claim),
    });
  }
}
// Copy for 40 other products, read while the word lists were made. Nobody has labelled it and nothing is measured on it.
const used = new Set(cases.map((item) => item.sku));
const others = Object.keys(TEMPTING).flatMap((category) => shuffled(products.filter((facts) => facts.category === category && !used.has(facts.sku))).slice(0, 4));
others.forEach((facts, index) =>
  cases.push({ id: `practice-${String(index + 1).padStart(2, "0")}`, split: "practice", sku: facts.sku, channel: CHANNELS[index % 3]!.id, tone: (["warm", "plain", "crisp"] as const)[index % 3 === 0 ? 0 : Math.floor(index / 3) % 3]!, sample: "", avoid: [], traits: traitsOf(facts), tempting: [] }),
);
writeFileSync("eval/cases.json", `${JSON.stringify(cases, null, 1)}\n`);
const count = (split: string, trait?: string) => cases.filter((item) => item.split === split && (!trait || item.traits.includes(trait))).length;
for (const split of ["dev", "test", "practice"]) console.log(split, count(split), ["thin", "middling", "full", "instruction", "misspelt"].map((trait) => `${trait} ${count(split, trait)}`).join(", "));
