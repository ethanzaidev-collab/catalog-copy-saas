import type { Copy } from "@/core/types";
import { descriptionText, lengthOf } from "@/core/types";
import { Changes } from "@/ui/copy";
import type { Item } from "./review";

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const DECISIONS = { approved: "approved this copy", edited: "edited this copy", rejected: "rejected this copy", reopened: "opened this copy again" };

const asText = (copy: Copy) => [copy.title.text, ...copy.bullets.map((bullet) => bullet.text), descriptionText(copy)].join("\n");

/** Every version and every decision, newest first. A version can be compared with the one before it and brought back. */
export function Timeline({ item, mayRestore, onRestore }: { item: Item; mayRestore: boolean; onRestore: (copy: Copy) => void }) {
  const { draft, channel, versions, history } = item;
  const entries = [
    ...versions.map((version) => ({ at: version.at, key: `v${version.version}`, version, decision: undefined })),
    // An edit is already there as a version.
    ...history.filter((entry) => entry.action !== "edited").map((decision) => ({ at: decision.at, key: decision.id, version: undefined, decision })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  return (
    <section aria-label="History" className="mt-4 border-t border-line pt-4">
      {draft && (
        <p className="hint mb-4">
          Title {lengthOf(draft.copy.title.text)} of {channel.title.max} characters, description {lengthOf(descriptionText(draft.copy))} of {channel.description.max}.
        </p>
      )}
      <h3 className="mb-2 font-semibold">History</h3>
      <ol className="grid gap-1.5">
        {entries.map(({ key, at, version, decision }) => {
          if (decision) {
            return (
              <li key={key}>
                <span className="hint">{when.format(at)}</span> {decision.by || "A former member"} {DECISIONS[decision.action]}
                {decision.note ? `. ${decision.note}` : ""}
              </li>
            );
          }
          const earlier = versions.find((other) => other.version === version.version - 1);
          const author = version.author === "person" ? `${version.by || "A former member"} edited this copy` : version.author === "file" ? "Taken from the shop’s file" : `Written by the ${version.model}`;
          return (
            <li key={key}>
              <span className="hint">{when.format(at)}</span> {author}, version {version.version}.
              {earlier && (
                <details className="mt-1">
                  <summary className="link w-fit">What changed</summary>
                  <div className="mt-2 bg-paper px-4 py-3">
                    <Changes before={asText(earlier.copy)} after={asText(version.copy)} />
                    {mayRestore && (
                      <p className="mt-3">
                        <button type="button" className="button" onClick={() => onRestore(earlier.copy)}>
                          Go back to version {earlier.version}
                        </button>
                      </p>
                    )}
                  </div>
                </details>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
