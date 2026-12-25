/** Turns a line of the record into a sentence. An action without a sentence of its own is shown by its name. */
type Detail = Record<string, unknown>;

const text = (value: unknown): string => (Array.isArray(value) ? value.join(", ") || "none" : value === true ? "on" : value === false ? "off" : value === "" || value === null || value === undefined ? "none" : String(value));
const count = (value: unknown, one: string, many: string) => `${Number(value).toLocaleString("en-US")} ${Number(value) === 1 ? one : many}`;
const products = (value: unknown) => count(value, "product", "products");

const SENTENCES: Record<string, (detail: Detail) => string> = {
  "team.created": (d) => `Created the team ${text(d.name)}`,
  "team.policy": () => "Changed how copy gets approved",
  "import.uploaded": (d) => `Uploaded ${text(d.filename)}`,
  "import.finished": (d) => `Imported ${products(d.accepted)} from ${text(d.filename)}, left out ${count(d.skipped, "row", "rows")}`,
  "rules.created": (d) => `Made the rule set ${text(d.name)}`,
  "rules.changed": (d) => `Changed the rule set ${text(d.name)}, now version ${text(d.version)}`,
  "rules.archived": (d) => `Archived the rule set ${text(d.name)}`,
  "batch.started": (d) => `${d.kind === "check" ? "Started a check of the shop’s copy" : "Started a batch"} for ${products(d.products)} by the rules “${text(d.rules)}”, version ${text(d.version)}`,
  "batch.exported": (d) => `Exported ${products(d.products)}${d.format === "google" ? " as a Google product file" : ""}`,
  "batch.paused": () => "Paused a batch",
  "batch.resumed": () => "Let a batch go on",
  "batch.retried": (d) => `Had ${products(d.products)} written again that had failed`,
  "batch.delivered": (d) => `Handed ${products(d.products)} over to the shop`,
  "billing.planChosen": (d) => `Chose the plan ${text(d.plan)}`,
  "billing.checkoutOpened": (d) => `Opened the payment page for the plan ${text(d.plan)}`,
  "billing.changed": () => "The payment provider reported a change",
  "member.invited": (d) => `Invited ${text(d.email)} as ${text(d.role)}`,
  "member.invitationWithdrawn": (d) => `Withdrew the invitation to ${text(d.email)}`,
  "member.joined": (d) => `Joined as ${text(d.role)}`,
  "member.declined": (d) => `${text(d.email)} declined the invitation`,
  "member.roleChanged": (d) => `Changed the role of ${text(d.email)}`,
  "member.removed": (d) => `Removed ${text(d.email)}`,
  "member.left": (d) => `${text(d.email)} left the team`,
  "key.created": (d) => `Made the API key ${text(d.name)}`,
  "key.revoked": (d) => `Revoked the API key ${text(d.name)}`,
  "team.exported": () => "Downloaded all data of the team",
  "copy.approved": (d) => `Approved the copy of ${text(d.sku)}, version ${text(d.version)}${Number(d.overruled) > 0 ? `, although ${count(d.overruled, "statement was", "statements were")} not backed. Reason: ${text(d.note)}` : ""}`,
  "copy.approvedTogether": (d) => `Approved ${count(d.approved, "text", "texts")} that passed every check${Number(d.held) > 0 ? `, ${text(d.held)} held back` : ""}`,
  "copy.edited": (d) => `Edited the copy of ${text(d.sku)}, now version ${text(d.version)}`,
  "copy.rejected": (d) => `Rejected the copy of ${text(d.sku)}, version ${text(d.version)}${d.note ? `. Reason: ${text(d.note)}` : ""}`,
  "copy.rewriteAsked": (d) => `Asked for a new wording of one part of ${text(d.sku)}`,
  "copy.rechecked": (d) => `Checked copy again after an import: ${count(d.changed, "text", "texts")} changed status, ${count(d.reopened, "approved one was", "approved ones were")} opened again`,
  "fact.confirmed": (d) => `Confirmed for ${text(d.sku)}: ${text(d.label)}, ${text(d.value)}. Known from: ${text(d.note)}`,
  "fact.withdrawn": (d) => `Took back for ${text(d.sku)}: ${text(d.label)}, ${text(d.value)}`,
  "spot.drawn": (d) => `Drew ${count(d.count, "text", "texts")} for a spot check`,
  "spot.missed": (d) => `Found something the check had missed: “${text(d.sentence)}”. ${text(d.reason)}`,
  "record.exported": () => "Downloaded this record",
};
export const KNOWN_ACTIONS = Object.keys(SENTENCES);

export const inWords = (action: string, detail: Detail): string => SENTENCES[action]?.(detail) ?? action;

const NAMES: Record<string, string> = {
  approveTogether: "Approve in one go",
  secondPerson: "Second person after an edit",
  "title.max": "Title, characters",
  "bullets.min": "Fewest bullets",
  "bullets.max": "Most bullets",
  "bullets.maxLength": "One bullet, characters",
  "description.max": "Description, characters",
  plan: "Plan",
  status: "Status",
  endsWithPeriod: "Ends with the period",
  role: "Role",
  tone: "Tone",
  avoid: "Words to avoid",
  sample: "Sample",
  name: "Name",
  channel: "Channel",
};

const flat = (value: unknown, prefix = ""): [string, string][] =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, inner]) => flat(inner, prefix ? `${prefix}.${key}` : key))
    : [[prefix, text(value)]];

/** The values before and after a change, one line each, without the ones that stayed the same. */
export function valuesOf(detail: Detail): { name: string; was?: string; is: string }[] {
  if (!detail.after) return [];
  const before = new Map(detail.before ? flat(detail.before) : []);
  return flat(detail.after).flatMap(([key, is]) => {
    const was = before.get(key);
    if (was === is) return [];
    return [{ name: NAMES[key] ?? key, is, ...(was === undefined ? {} : { was }) }];
  });
}
