/**
 * Which parts have to be labelled as written by AI. The rule leans to one side: once a model wrote a draft of
 * this copy, a part counts as AI-written unless it is word for word what the shop had before. A person's edit
 * does not take the label off, because nobody can tell from the text how much of it is still the model's.
 */
import { descriptionText, type Copy } from "./types";

export interface Origin {
  title: boolean;
  bullets: boolean;
  description: boolean;
}

export function aiWritten(copy: Copy, modelWrote: boolean, before: Copy | null): Origin {
  const bullets = (value: Copy) => value.bullets.map((bullet) => bullet.text).join("\n");
  return {
    title: modelWrote && copy.title.text !== before?.title.text,
    bullets: modelWrote && copy.bullets.length > 0 && !(before && bullets(copy) === bullets(before)),
    description: modelWrote && !(before && descriptionText(copy) === descriptionText(before)),
  };
}
