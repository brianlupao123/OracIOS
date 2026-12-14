import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { APPROVED_EMPLOYEE_ROLES } from "./permissions.js";

const MAX_ROWS = 1000;
const moneySchema = z.strictObject({
  gross_minor: z.number().int().min(0).max(1_000_000_000_000),
  deductions_minor: z.number().int().min(0).max(1_000_000_000_000),
  net_minor: z.number().int().min(0).max(1_000_000_000_000)
});

const controlTotalsSchema = z.strictObject({
  gross_minor: z.number().int().min(0),
  deductions_minor: z.number().int().min(0),
  net_minor: z.number().int().min(0)
});

const payrollImportSchema = z.strictObject({
  period_start: z.iso.date(),
  period_end: z.iso.date(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  source_reference: z.string().trim().min(1).max(100),
  source_revision: z.number().int().positive(),
  control_totals: controlTotalsSchema,
  rows: z.array(moneySchema.extend({
    employee_code: z.string().trim().min(1).max(100)
  })).min(1).max(MAX_ROWS)
});

export function preparePayslipBatch(input, users) {
  const parsed = payrollImportSchema.safeParse(input);
  if (!parsed.success) {
    const fields = new Set(parsed.error.issues.map(({ path }) => path.join(".") || "batch"));
    return { issues: Array.from(fields, (field) => ({ code: "INVALID_FIELD", field })) };
  }

  const batch = parsed.data;
  const issues = [];
  if (batch.period_end < batch.period_start) {
    issues.push({ code: "PERIOD_ORDER", field: "period_end" });
  }

  const workersByCode = new Map();
  for (const user of users) {
    if (!APPROVED_EMPLOYEE_ROLES.includes(user.role) || typeof user.employee_code !== "string") continue;
    const code = user.employee_code.trim();
    if (!code || !user.id) continue;
    const ids = workersByCode.get(code) || [];
    ids.push(user.id);
    workersByCode.set(code, ids);
  }

  const seen = new Set();
  const rows = [];
  const totals = { gross_minor: 0, deductions_minor: 0, net_minor: 0 };
  for (const [index, row] of batch.rows.entries()) {
    const rowNumber = index + 1;
    const code = row.employee_code;
    if (seen.has(code)) issues.push({ code: "DUPLICATE_EMPLOYEE", row: rowNumber });
    seen.add(code);

    const matches = workersByCode.get(code) || [];
    if (matches.length !== 1) {
      issues.push({ code: matches.length ? "AMBIGUOUS_EMPLOYEE" : "UNKNOWN_EMPLOYEE", row: rowNumber });
    } else {
      rows.push({ ...row, worker_id: matches[0] });
    }
    if (row.gross_minor - row.deductions_minor !== row.net_minor) {
      issues.push({ code: "NET_TOTAL_MISMATCH", row: rowNumber });
    }
    for (const key of Object.keys(totals)) totals[key] += row[key];
  }
  for (const key of Object.keys(totals)) {
    if (totals[key] !== batch.control_totals[key]) {
      issues.push({ code: "CONTROL_TOTAL_MISMATCH", field: "control_totals." + key });
    }
  }
  if (issues.length) return { issues };

  const canonicalRows = rows.sort((left, right) =>
    (left.employee_code > right.employee_code) - (left.employee_code < right.employee_code)
  );
  const snapshot = { ...batch, rows: canonicalRows };
  const hash = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
  return { batch: snapshot, hash };
}

function samePeriodAndCurrency(left, right) {
  return left.period_start === right.period_start && left.period_end === right.period_end && left.currency === right.currency;
}

export function payslipBatchStatus(record, batches) {
  if (record.status === "approved") {
    const hasApprovedReplacement = batches.some((batch) =>
      samePeriodAndCurrency(record, batch) && batch.source_reference === record.source_reference &&
      batch.source_revision > record.source_revision && batch.status === "approved"
    );
    return hasApprovedReplacement ? "superseded" : "approved";
  }
  return batches.some((batch) => batch.supersedes_id === record.id) ? "superseded" : record.status;
}

export function summarizePayslipBatch(record, batches) {
  const {
    id, source_reference, source_revision, period_start, period_end, currency, rows, staged_at, supersedes_id, approved_at
  } = record;
  return {
    id, source_reference, source_revision, period_start, period_end, currency, staged_at, supersedes_id,
    approved_at: approved_at || null,
    row_count: rows.length,
    status: payslipBatchStatus(record, batches)
  };
}

export function savedPayslipSnapshotIsCurrent(record, users) {
  const { period_start, period_end, currency, source_reference, source_revision, control_totals, rows } = record;
  const input = rows.map(({ employee_code, gross_minor, deductions_minor, net_minor }) => ({
    employee_code, gross_minor, deductions_minor, net_minor
  }));
  const prepared = preparePayslipBatch({
    period_start, period_end, currency, source_reference, source_revision, control_totals, rows: input
  }, users);
  if (prepared.hash !== record.preview_hash) return false;
  const savedWorkers = new Map(rows.map(({ employee_code, worker_id }) => [employee_code, worker_id]));
  return prepared.batch.rows.every(({ employee_code, worker_id }) => savedWorkers.get(employee_code) === worker_id);
}

export function recordPayslipBatch(batches, prepared, actorId) {
  const { batch, hash } = prepared;
  const samePeriod = batches.filter((item) => samePeriodAndCurrency(item, batch));
  const history = samePeriod.filter((item) => item.source_reference === batch.source_reference);
  const replay = history.find((item) => item.source_revision === batch.source_revision);
  if (replay) {
    if (replay.preview_hash === hash) return { record: replay, created: false };
    return { conflict: {
      code: "PAYROLL_REVISION_CONFLICT",
      message: "This source revision is already saved with different payroll data. Use a new revision."
    } };
  }

  // Revisions are appended under the store write lock and must move forward.
  const previous = history.at(-1);
  if (previous && batch.source_revision < previous.source_revision) {
    return { conflict: {
      code: "PAYROLL_REVISION_OUTDATED",
      message: "A newer revision of this source is already saved."
    } };
  }

  const competing = samePeriod.filter((item) => item.source_reference !== batch.source_reference);
  const latestBySource = new Map(competing.map((item) => [item.source_reference, item]));
  const approvedBySource = new Map(competing.filter((item) => item.status === "approved")
    .map((item) => [item.source_reference, item]));
  const workerIds = new Set(batch.rows.map((row) => row.worker_id));
  for (const other of [...latestBySource.values(), ...approvedBySource.values()]) {
    if (other.rows.some((row) => workerIds.has(row.worker_id))) {
      return { conflict: {
        code: "PAYROLL_WORKER_PERIOD_CONFLICT",
        message: "At least one worker already has a saved batch under another reference for this period and currency."
      } };
    }
  }

  const record = {
    ...batch,
    id: randomUUID(),
    preview_hash: hash,
    status: "pending_review",
    staged_by: actorId,
    staged_at: new Date().toISOString(),
    supersedes_id: previous?.id || null
  };
  batches.push(record);
  return { record, created: true };
}
