/**
 * What a team decides about its copy for one channel. A channel's own limits are the ceiling:
 * a team can be stricter than the channel, never looser, because the channel would turn the copy down.
 */
import { z } from "zod";
import { CHANNELS, findChannel } from "./channels";
import { cleanText } from "./gate/text";
import type { Channel, Voice } from "./types";

const count = z.int("Enter whole numbers.").min(0, "A limit cannot be negative.");

export const ruleSet = z
  .strictObject({
    channel: z.string().refine((id) => findChannel(id) !== undefined, "Choose a channel."),
    title: z.strictObject({ max: count.min(10, "A title needs room for at least 10 characters.") }),
    bullets: z.strictObject({ min: count, max: count, maxLength: count.min(20, "A bullet needs room for at least 20 characters.") }),
    description: z.strictObject({ max: count.min(40, "A description needs room for at least 40 characters.") }),
    tone: z.enum(["plain", "warm", "crisp"]),
    avoid: z
      .array(z.string().transform(cleanText).pipe(z.string().min(1).max(60, "A word to avoid can have at most 60 characters.")))
      .max(50, "List at most 50 words to avoid.")
      .transform((list) => [...new Set(list)]),
    sample: z.string().max(2000, "The sample can have at most 2,000 characters.").transform(cleanText),
  })
  .superRefine((rules, context) => {
    const channel = findChannel(rules.channel);
    if (!channel) return;
    const problem = (message: string) => context.addIssue({ code: "custom", message });
    const over = (what: string, value: number, ceiling: number) => {
      if (value > ceiling) problem(`${channel.name} allows at most ${ceiling} ${what}. Your limit can be lower, not higher.`);
    };
    over("characters in a title", rules.title.max, channel.title.max);
    over("bullets", rules.bullets.max, channel.bullets.max);
    over("characters in a bullet", rules.bullets.maxLength, channel.bullets.maxLength);
    over("characters in a description", rules.description.max, channel.description.max);
    if (rules.bullets.min < channel.bullets.min) problem(`${channel.name} asks for at least ${channel.bullets.min} bullets.`);
    if (rules.bullets.min > rules.bullets.max) problem("The smallest number of bullets is larger than the largest.");
  });

export type RuleSet = z.output<typeof ruleSet>;

export function defaultRules(channel: Channel): RuleSet {
  const { id, title, bullets, description } = channel;
  return { channel: id, title: { ...title }, bullets: { ...bullets }, description: { ...description }, tone: "plain", avoid: [], sample: "" };
}

/** The rule sets every new team starts with. */
export const STARTING_SETS = CHANNELS.map((channel) => ({ name: channel.name, rules: defaultRules(channel) }));

/**
 * The channel as this team uses it. The stricter of the two limits holds even if the channel's own
 * became stricter after the rule set was saved.
 */
export function applied(rules: RuleSet): { channel: Channel; voice: Voice } | undefined {
  const channel = findChannel(rules.channel);
  if (!channel) return undefined;
  return {
    channel: {
      ...channel,
      title: { max: Math.min(channel.title.max, rules.title.max) },
      bullets: {
        min: Math.max(channel.bullets.min, rules.bullets.min),
        max: Math.min(channel.bullets.max, rules.bullets.max),
        maxLength: Math.min(channel.bullets.maxLength, rules.bullets.maxLength),
      },
      description: { max: Math.min(channel.description.max, rules.description.max) },
    },
    voice: { tone: rules.tone, avoid: rules.avoid, sample: rules.sample },
  };
}
