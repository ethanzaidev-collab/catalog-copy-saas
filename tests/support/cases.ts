/** One valid call of every team operation, for the tests that try all of them. */
import type { Role } from "@/server/schema";
import { csvFor, HONEST, MAPPING, type World } from "./world";

export interface Case {
  /** Written out by hand, not read from the operation: the test has to notice when the operation changes. */
  roles: Role[];
  input: (world: World) => unknown;
  /** Names something by id, so it is also tried with another team's ids. */
  ids: boolean;
}
const all: Role[] = ["owner", "editor", "reviewer"];
const writers: Role[] = ["owner", "editor"];
const rules = { channel: "storefront", title: { max: 60 }, bullets: { min: 3, max: 5, maxLength: 100 }, description: { max: 500 }, tone: "plain", avoid: [], sample: "" };

export const TEAM_CASES: Record<string, Case> = {
  "members.list": { roles: all, ids: false, input: () => ({}) },
  "members.invite": { roles: ["owner"], ids: false, input: () => ({ email: "new.colleague@people.example", role: "editor" }) },
  "members.withdrawInvitation": { roles: ["owner"], ids: true, input: (w) => ({ invitationId: w.invitationId }) },
  "members.setRole": { roles: ["owner"], ids: true, input: (w) => ({ userId: w.people.reviewer.userId, role: "editor" }) },
  "members.remove": { roles: ["owner"], ids: true, input: (w) => ({ userId: w.people.reviewer.userId }) },
  "members.leave": { roles: all, ids: false, input: () => ({}) },
  "teams.policy": { roles: all, ids: false, input: () => ({}) },
  "teams.setPolicy": { roles: ["owner"], ids: false, input: () => ({ approveTogether: false, secondPerson: true }) },
  "rulesets.list": { roles: all, ids: false, input: () => ({}) },
  "rulesets.create": { roles: writers, ids: false, input: () => ({ name: "Another set", rules }) },
  "rulesets.update": { roles: writers, ids: true, input: (w) => ({ rulesetId: w.rulesetId, version: 1, name: "Own storefront", rules }) },
  "rulesets.archive": { roles: writers, ids: true, input: (w) => ({ rulesetId: w.rulesetId }) },
  "imports.limits": { roles: writers, ids: false, input: () => ({}) },
  "imports.upload": { roles: writers, ids: false, input: () => ({ filename: "a.csv", bytes: new Uint8Array(csvFor("UP")) }) },
  "imports.get": { roles: writers, ids: true, input: (w) => ({ importId: w.openImportId }) },
  "imports.commit": { roles: writers, ids: true, input: (w) => ({ importId: w.openImportId, mapping: MAPPING }) },
  "imports.list": { roles: all, ids: false, input: () => ({}) },
  "products.count": { roles: writers, ids: true, input: (w) => ({ importId: w.importId }) },
  "products.list": { roles: all, ids: false, input: () => ({}) },
  "products.readiness": { roles: all, ids: true, input: (w) => ({ rulesetId: w.rulesetId, importId: w.importId }) },
  "products.exportReadiness": { roles: all, ids: true, input: (w) => ({ rulesetId: w.rulesetId, importId: w.importId }) },
  "facts.confirm": { roles: writers, ids: true, input: (w) => ({ productId: w.productId, label: "Finish", value: "Matt", note: "seen on the sample" }) },
  "facts.withdraw": { roles: writers, ids: true, input: (w) => ({ productId: w.productId, factId: "c1" }) },
  "batches.create": { roles: writers, ids: true, input: (w) => ({ kind: "write", rulesetId: w.rulesetId, importId: w.importId }) },
  "batches.list": { roles: all, ids: false, input: () => ({}) },
  "batches.get": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "batches.export": { roles: writers, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "batches.pause": { roles: writers, ids: true, input: (w) => ({ batchId: w.failedBatchId }) },
  "batches.resume": { roles: writers, ids: true, input: (w) => ({ batchId: w.pausedBatchId }) },
  "batches.retry": { roles: writers, ids: true, input: (w) => ({ batchId: w.failedBatchId }) },
  "batches.deliver": { roles: writers, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "items.list": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "items.get": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem }) },
  "items.approve": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1 }) },
  "items.approveReady": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "items.edit": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1, copy: HONEST }) },
  "items.rewrite": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1, path: "description.0" }) },
  "items.reject": { roles: all, ids: true, input: (w) => ({ itemId: w.readyItem, version: 1 }) },
  "spotChecks.get": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId }) },
  "spotChecks.draw": { roles: all, ids: true, input: (w) => ({ batchId: w.batchId, count: 5 }) },
  "spotChecks.answer": { roles: all, ids: true, input: (w) => ({ checkId: w.spotCheckId, result: "fine" }) },
  "record.list": { roles: ["owner"], ids: false, input: () => ({}) },
  "record.export": { roles: ["owner"], ids: false, input: () => ({}) },
  "billing.usage": { roles: all, ids: false, input: () => ({}) },
  "billing.choosePlan": { roles: ["owner"], ids: false, input: () => ({ plan: "catalog" }) },
  "billing.manage": { roles: ["owner"], ids: false, input: () => ({}) },
  "billing.refresh": { roles: ["owner"], ids: false, input: () => ({}) },
  "keys.list": { roles: ["owner"], ids: false, input: () => ({}) },
  "keys.create": { roles: ["owner"], ids: false, input: () => ({ name: "Another key" }) },
  "keys.revoke": { roles: ["owner"], ids: true, input: (w) => ({ keyId: w.keyId }) },
  "copy.check": { roles: all, ids: false, input: () => ({ rules: "Own storefront", product: { name: "Mug", category: "Drinkware", attributes: { Material: "Cork" }, notes: "A mug." }, copy: { title: "Mug", bullets: ["Cork"], description: "A mug." } }) },
  "copy.approved": { roles: all, ids: true, input: (w) => ({ sku: `${w.marker}-3` }) },
  "team.export": { roles: ["owner"], ids: false, input: () => ({}) },
  "team.delete": { roles: ["owner"], ids: false, input: (w) => ({ confirm: w.name }) },
};
