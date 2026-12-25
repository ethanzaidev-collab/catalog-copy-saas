/** The complete list. The access tests walk it, and a scan of the source fails if anything goes around it. */
import { createBatch, exportBatch, getBatch, listBatches } from "./batches";
import { checkReadiness, commitImport, countProducts, exportReadiness, getImport, listImports, listProducts, uploadFile, uploadLimits } from "./catalog";
import type { Operation } from "./core";
import { confirmFact, withdrawFact } from "./facts";
import { exportRecord, listRecord } from "./record";
import { approveItem, approveReady, editItem, getItem, listItems, rejectItem, rewriteItem } from "./review";
import { archiveRuleset, createRuleset, listRulesets, updateRuleset } from "./rulesets";
import { answerSpotCheck, drawSpotChecks, getSpotChecks } from "./spot-checks";
import { createTeam, getPolicy, listMembers, me, setPolicy } from "./teams";

export const operations = {
  me,
  createTeam,
  listMembers,
  getPolicy,
  setPolicy,
  listRulesets,
  createRuleset,
  updateRuleset,
  archiveRuleset,
  uploadLimits,
  uploadFile,
  getImport,
  commitImport,
  listImports,
  countProducts,
  listProducts,
  checkReadiness,
  exportReadiness,
  confirmFact,
  withdrawFact,
  createBatch,
  listBatches,
  getBatch,
  exportBatch,
  listItems,
  getItem,
  approveItem,
  approveReady,
  editItem,
  rewriteItem,
  rejectItem,
  getSpotChecks,
  drawSpotChecks,
  answerSpotCheck,
  listRecord,
  exportRecord,
} as const;

export const allOperations = Object.values(operations) as unknown as Operation[];
