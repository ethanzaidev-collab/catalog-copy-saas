import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { checkCopy } from "@/core/gate/check";
import { DEFAULT_VOICE } from "@/core/types";
import { Changes, Marked, Tag } from "@/ui/copy";
import { inWords, KNOWN_ACTIONS, valuesOf } from "@/ui/record";
import { OPEN_CHANNEL, product, saying } from "../support/facts";

const HOSTILE = ['<img src=x onerror="alert(1)">', "<script>alert(1)</script>", "[click](javascript:alert(1))", "**bold** <b>b</b>", "&lt;b&gt;"];

describe("hostile text is shown as text", () => {
  test.each(HOSTILE)("%s", (text) => {
    const facts = product(text, "Drinkware", { [text]: text }, text);
    const marks = checkCopy(saying(text), facts, OPEN_CHANNEL, DEFAULT_VOICE).segments.at(-1)!.marks;
    const html = renderToStaticMarkup(
      <>
        <Tag facts={facts} used={new Set()} />
        <Marked text={text} marks={marks} facts={facts} />
        <Changes before="Before" after={text} />
        <p>{inWords("copy.rejected", { sku: text, version: 1, note: text })}</p>
      </>,
    );
    expect(html).not.toMatch(/<(?:img|script|b|a|strong)[\s>]/);
  });
});

describe("marked copy", () => {
  const facts = product("Fen Mug", "Drinkware", { Capacity: "300 ml", Size: "8 x 9 cm" });
  const render = (sentence: string) => {
    const marks = checkCopy(saying(sentence), facts, OPEN_CHANNEL, DEFAULT_VOICE).segments.at(-1)!.marks;
    return renderToStaticMarkup(<Marked text={sentence} marks={marks} facts={facts} />);
  };

  test("reads the same with and without the marks", () => {
    for (const sentence of ["The Fen Mug holds 300 ml.", "Waterproof, best mug: 8 x 9 cm!", "Nothing here."]) {
      const visible = render(sentence)
        .replace(/<sup.*?<\/sup>/g, "")
        .replace(/<span class="sr-only">.*?<\/span>/g, "")
        .replace(/<[^>]+>/g, "");
      expect(visible).toBe(sentence);
    }
  });

  test("one row gives one mark, not one per number", () => {
    expect(render("Size: 8 x 9 cm.").match(/<sup/g)).toHaveLength(1);
  });

  test("the difference is in the words too, not only in the colour", () => {
    expect(render("Waterproof.")).toContain("not backed by the product data");
    expect(render("Holds 300 ml.")).toContain("row 3, Capacity: 300 ml");
  });
});

describe("the record", () => {
  test("has a sentence for every action the server writes down, and for no other", () => {
    const source = ["src/server/operations", "src/server"].flatMap((folder) =>
      readdirSync(folder).filter((name) => name.endsWith(".ts")).map((name) => readFileSync(`${folder}/${name}`, "utf8")),
    );
    const named = source.flatMap((text) => [...text.matchAll(/(?:audit\(|actorId: [^}]*?action: )([^,]+),/g)].map((match) => match[1]!));
    const written = named.flatMap((text) => [...text.matchAll(/"([a-z]+\.[A-Za-z]+)"/g)].map((match) => match[1]!));
    expect([...new Set(written)].sort()).toEqual(KNOWN_ACTIONS.toSorted());
    for (const action of KNOWN_ACTIONS) expect(inWords(action, {})).not.toMatch(/undefined|\[object/);
  });

  test("shows only the values that changed", () => {
    const detail = { before: { title: { max: 70 }, bullets: { min: 3, max: 5 }, avoid: [] }, after: { title: { max: 55 }, bullets: { min: 3, max: 4 }, avoid: ["cheap", "new"] } };
    expect(valuesOf(detail)).toEqual([
      { name: "Title, characters", was: "70", is: "55" },
      { name: "Most bullets", was: "5", is: "4" },
      { name: "Words to avoid", was: "none", is: "cheap, new" },
    ]);
  });
});
