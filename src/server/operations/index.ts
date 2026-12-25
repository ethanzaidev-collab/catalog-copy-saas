/** The complete list. The access tests walk it, and a scan of the source fails if anything goes around it. */
import { createBatch, exportBatch, getBatch, listBatches } from "./batches";
import { commitImport, countProducts, getImport, listImports, listProducts, uploadFile, uploadLimits } from "./catalog";
import type { Operation } from "./core";
import { approveItem, approveReady, editItem, getItem, listItems, rejectItem } from "./review";
import { createTeam, listMembers, me } from "./teams";

export const operations = {
  me,
  createTeam,
  listMembers,
  uploadLimits,
  uploadFile,
  getImport,
  commitImport,
  listImports,
  countProducts,
  listProducts,
  createBatch,
  listBatches,
  getBatch,
  exportBatch,
  listItems,
  getItem,
  approveItem,
  approveReady,
  editItem,
  rejectItem,
} as const;

export const allOperations = Object.values(operations) as unknown as Operation[];
