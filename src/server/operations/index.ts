/** The complete list. The access tests walk it, and a scan of the source fails if anything goes around it. */
import { createBatch, deliverBatch, exportBatch, getBatch, listBatches, pauseBatch, resumeBatch, retryBatch } from "./batches";
import { choosePlan, getUsage, manageBilling, refreshBilling } from "./billing";
import { checkReadiness, commitImport, countProducts, exportReadiness, getImport, listImports, listProducts, uploadFile, uploadLimits } from "./catalog";
import type { Operation } from "./core";
import { confirmFact, withdrawFact } from "./facts";
import { checkText, createKey, getApproved, listKeys, revokeKey } from "./keys";
import { answerInvitation, invite, leaveTeam, listMembers, myInvitations, removeMember, setRole, withdrawInvitation } from "./members";
import { overview, retryFailedItems, retryFailedJob } from "./operator";
import { exportRecord, listRecord } from "./record";
import { approveItem, approveReady, editItem, getItem, listItems, rejectItem, rewriteItem } from "./review";
import { archiveRuleset, createRuleset, listRulesets, updateRuleset } from "./rulesets";
import { answerSpotCheck, drawSpotChecks, getSpotChecks } from "./spot-checks";
import { deleteTeam, exportTeam } from "./team-data";
import { createTeam, getPolicy, me, setPolicy } from "./teams";

export const operations = {
  me,
  createTeam,
  myInvitations,
  answerInvitation,
  listMembers,
  invite,
  withdrawInvitation,
  setRole,
  removeMember,
  leaveTeam,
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
  pauseBatch,
  resumeBatch,
  retryBatch,
  deliverBatch,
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
  getUsage,
  choosePlan,
  manageBilling,
  refreshBilling,
  listKeys,
  createKey,
  revokeKey,
  checkText,
  getApproved,
  exportTeam,
  deleteTeam,
  overview,
  retryFailedJob,
  retryFailedItems,
} as const;

export const allOperations = Object.values(operations) as unknown as Operation[];
