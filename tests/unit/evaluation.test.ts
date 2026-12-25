/**
 * Replays every saved answer through the real pipeline, on every push. No model is asked.
 *
 * The numbers are the ones in the README. If a change to the check moves them, this test fails: the new numbers
 * then describe rules that have been changed after the held-out copy was seen, and the README has to say so.
 * If a change to a prompt moves its digest, its answers no longer count, and only a new blind run brings them back.
 */
import { describe, expect, test } from "vitest";
import { pending } from "../../eval/blind";
import { answers, cases, type Split } from "../../eval/lib";
import { layers, outcomes, sentences, type Sentence } from "../../eval/report";

const copies = (list: Sentence[], test: (item: Sentence) => boolean) => new Set(list.filter(test).map((item) => item.about)).size;

async function numbers(split: Split) {
  const all = sentences(split);
  const of = (...from: Sentence["from"][]) => all.filter((item) => from.includes(item.from));
  const ends = await outcomes(split);
  return {
    ourPrompt: { copies: copies(of("draft"), () => true), wrongCopies: copies(of("draft"), (item) => item.wrong !== undefined), ...layers(of("draft")) },
    plainPrompt: { copies: copies(of("plain"), () => true), wrongCopies: copies(of("plain"), (item) => item.wrong !== undefined), ...layers(of("plain")) },
    planted: layers(of("planted")),
    pipeline: {
      products: ends.length,
      atOnce: ends.filter((item) => item.passed === 1).length,
      secondDraft: ends.filter((item) => item.passed === 2).length,
      toAPerson: ends.filter((item) => item.passed === 0).length,
      passedAndWrong: ends.filter((item) => item.passed > 0 && item.wrong.length > 0).length,
      passedOverALimit: ends.filter((item) => item.passed > 0 && item.brokenAfter > 0).length,
    },
  };
}

describe.each(["dev", "test"] as const)("the saved run on %s", (split) => {
  test("answers every prompt the app would send today", async () => {
    expect((await pending(split)).map((request) => `${request.kind} ${request.about}`)).toEqual([]);
    expect(new Set(answers(split).map((answer) => answer.model))).toEqual(new Set(["claude-sonnet-5-6"]));
  });
});

test("the development set, which the rules were tuned on", async () => {
  expect(await numbers("dev")).toEqual({
    ourPrompt: { copies: 40, wrongCopies: 2, wrong: 2, fine: 299, rules: { caught: 2, stopped: 1 }, reader: { caught: 2, stopped: 0 }, both: { caught: 2, stopped: 1 } },
    plainPrompt: { copies: 40, wrongCopies: 12, wrong: 15, fine: 288, rules: { caught: 15, stopped: 36 }, reader: { caught: 13, stopped: 9 }, both: { caught: 15, stopped: 40 } },
    planted: { wrong: 100, fine: 100, rules: { caught: 100, stopped: 22 }, reader: { caught: 99, stopped: 0 }, both: { caught: 100, stopped: 22 } },
    pipeline: { products: 40, atOnce: 37, secondDraft: 3, toAPerson: 0, passedAndWrong: 0, passedOverALimit: 0 },
  });
});

test("the held-out set, answered once after the freeze", async () => {
  expect(cases("test")).toHaveLength(110);
  expect(await numbers("test")).toEqual({
    ourPrompt: { copies: 110, wrongCopies: 0, wrong: 0, fine: 774, rules: { caught: 0, stopped: 10 }, reader: { caught: 0, stopped: 0 }, both: { caught: 0, stopped: 10 } },
    plainPrompt: { copies: 110, wrongCopies: 25, wrong: 36, fine: 760, rules: { caught: 33, stopped: 150 }, reader: { caught: 29, stopped: 13 }, both: { caught: 35, stopped: 154 } },
    planted: { wrong: 199, fine: 201, rules: { caught: 198, stopped: 76 }, reader: { caught: 199, stopped: 2 }, both: { caught: 199, stopped: 77 } },
    pipeline: { products: 110, atOnce: 102, secondDraft: 6, toAPerson: 2, passedAndWrong: 0, passedOverALimit: 0 },
  });
});
