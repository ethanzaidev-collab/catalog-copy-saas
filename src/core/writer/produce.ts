/** One product, one channel: write, check, rewrite once with the reasons, check again. */
import { checkCopy, cleanCopy } from "../gate/check";
import { descriptionText, lengthOf, segmentsOf, type Channel, type Copy, type ProductFacts, type Report, type Voice } from "../types";
import type { Writer } from "./types";

export interface Draft {
  copy: Copy;
  report: Report;
}

/** What a rewrite is told: the exact words that failed and why. */
export function problemsOf({ copy, report }: Draft): string[] {
  const found = report.limits.map((limit) => limit.message);
  const segments = segmentsOf(copy);
  for (const part of report.segments) {
    const text = segments.find((item) => item.path === part.path)?.segment.text ?? "";
    for (const mark of part.marks) {
      if (mark.status === "unsupported") found.push(`${part.path}: “${text.slice(mark.start, mark.end)}”. ${mark.message}`);
    }
  }
  return found;
}

/** Whole sentences at the end can go without changing what the rest says. Nothing is ever cut mid-sentence. */
export function trimToFit(copy: Copy, channel: Channel): Copy {
  const description = [...copy.description];
  while (description.length > 1 && lengthOf(descriptionText({ ...copy, description })) > channel.description.max) description.pop();
  const bullets = copy.bullets.filter((bullet) => lengthOf(bullet.text) <= channel.bullets.maxLength);
  return { ...copy, bullets: (bullets.length >= channel.bullets.min ? bullets : copy.bullets).slice(0, channel.bullets.max), description };
}

export async function produce(writer: Writer, facts: ProductFacts, channel: Channel, voice: Voice): Promise<Draft[]> {
  const attempt = async (previous?: Draft): Promise<Draft> => {
    const written = await writer.write({
      facts,
      channel,
      voice,
      ...(previous ? { previous: previous.copy, problems: problemsOf(previous) } : {}),
    });
    const copy = trimToFit(cleanCopy(written), channel);
    return { copy, report: checkCopy(copy, facts, channel, voice) };
  };
  const first = await attempt();
  if (first.report.clean) return [first];
  return [first, await attempt(first)];
}
