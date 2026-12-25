import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { checkCopy } from "@/core/gate/check";
import { DEFAULT_VOICE } from "@/core/types";
import { Marked, Tag } from "@/ui/copy";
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
