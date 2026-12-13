// B9: retention -- report-only local preview and decision table.
//
// This module contains no deletion path of any kind, automatic or manual.
// It only classifies fictional sample records against a decision table and
// reports what a retention policy would say, once one is actually approved.
// Every record class in RETENTION_DECISION_TABLE below is currently
// owner_approved: false; the seven-year figure on tax/accounting records is
// the master plan's own provisional number (ORAC_MASTER_REMAINING_WORK_AND_NEXT_MODEL_20261210.md,
// "Recorded decisions"), not a settled policy, so it still reports
// PENDING_OWNER_DECISION rather than a proposed-eligible date. A legal/
// operational hold always wins over age or any proposed period.

const freezeRows = (rows) => Object.freeze(rows.map((row) => Object.freeze(row)));

export const RETENTION_DECISION_TABLE = freezeRows([
  {
    record_class: "tax_accounting",
    label: "Tax / accounting documents (invoices, credit notes, statements)",
    retention_start_event: "document_issue_date",
    proposed_retention_years: 7,
    owner_approved: false,
    owner: "Finance / legal",
    note: "Seven years is a provisional figure only (master plan, 10 Dec 2026), pending Finance/legal confirmation."
  },
  {
    record_class: "hse_incident",
    label: "HSE incident and corrective action records",
    retention_start_event: "incident_closure_date",
    proposed_retention_years: null,
    owner_approved: false,
    owner: "HSE & Quality",
    note: "No retention period has been proposed yet."
  },
  {
    record_class: "hr_worker",
    label: "HR / worker records",
    retention_start_event: "employment_end_date",
    proposed_retention_years: null,
    owner_approved: false,
    owner: "Human Resources",
    note: "No retention period has been proposed yet."
  },
  {
    record_class: "fleet_maintenance",
    label: "Fleet maintenance and compliance records",
    retention_start_event: "service_event_date",
    proposed_retention_years: null,
    owner_approved: false,
    owner: "Fleet & Facilities",
    note: "No retention period has been proposed yet."
  }
]);

// Fictional, aged sample records for the local preview only. None of these
// are read from or written to any real collection.
export const FICTIONAL_AGED_SAMPLE_RECORDS = freezeRows([
  { id: "FIX-INV-OLD-1", record_class: "tax_accounting", document_issue_date: "2014-01-10", legal_hold: false },
  { id: "FIX-INV-OLD-2-HOLD", record_class: "tax_accounting", document_issue_date: "2013-06-01", legal_hold: true, hold_reason: "Fictional dispute reference HOLD-0001" },
  { id: "FIX-INC-OLD-1", record_class: "hse_incident", incident_closure_date: "2018-03-15", legal_hold: false },
  { id: "FIX-HR-OLD-1", record_class: "hr_worker", employment_end_date: "2016-11-30", legal_hold: false },
  { id: "FIX-FLEET-OLD-1", record_class: "fleet_maintenance", service_event_date: "2019-07-22", legal_hold: false },
  { id: "FIX-UNKNOWN-CLASS-1", record_class: "not_in_table", legal_hold: false }
]);

export function evaluateRetention(record, { today = new Date(), decisionTable = RETENTION_DECISION_TABLE } = {}) {
  // Holds take precedence even if the class has not been identified yet.
  if (record.legal_hold || record.operational_hold) {
    return {
      ...record,
      result: "ON_HOLD",
      message: `Hold honoured (${record.hold_reason || "reason not recorded"}) -- excluded from any retention-expiry calculation.`
    };
  }

  const classDef = decisionTable.find((c) => c.record_class === record.record_class);
  if (!classDef) {
    return { ...record, result: "UNKNOWN_CLASS", message: "Awaiting classification. No retention period applies yet." };
  }

  if (classDef.owner_approved !== true || classDef.proposed_retention_years == null) {
    return {
      ...record,
      result: "PENDING_OWNER_DECISION",
      message: `No owner-approved retention period exists for '${classDef.label}' (owner: ${classDef.owner}). ${classDef.note}`
    };
  }

  // Unreachable while every row above has owner_approved: false, but kept
  // correct in case a future, actually-approved row is added to the table.
  const startValue = record[classDef.retention_start_event];
  const startDate = startValue ? new Date(startValue) : null;
  if (!startDate || Number.isNaN(startDate.getTime())) {
    return { ...record, result: "PENDING_OWNER_DECISION", message: `Record is missing its retention start event ('${classDef.retention_start_event}').` };
  }
  const eligibleDate = new Date(startDate);
  eligibleDate.setUTCFullYear(eligibleDate.getUTCFullYear() + classDef.proposed_retention_years);
  const eligibleIso = eligibleDate.toISOString().slice(0, 10);
  return {
    ...record,
    result: today >= eligibleDate ? "PROPOSED_ELIGIBLE_FOR_REVIEW" : "PROPOSED_NOT_YET_ELIGIBLE",
    eligible_review_date: eligibleIso,
    message: `Proposed only (${classDef.proposed_retention_years} years from ${classDef.retention_start_event}), owner-approved. This is a review-eligibility flag, not a deletion -- nothing in this module ever deletes a record.`
  };
}

export const getRetentionPreview = (req, res) => {
  try {
    const actor = (req.db?.users || []).find((u) => u.id === req.user?.id);
    if (!req.user?.id || !actor || actor.is_active === false || actor.role !== "Admin") {
      return res.status(403).json({ success: false, message: "Only Admin may view the retention preview." });
    }
    // Never accept caller-supplied records, policy overrides or hold changes.
    if (req.body !== undefined && (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length)) {
      return res.status(400).json({ success: false, message: "The preview uses built-in fictional records only." });
    }
    const results = FICTIONAL_AGED_SAMPLE_RECORDS.map((record) => evaluateRetention(record));
    return res.json({
      success: true,
      data: {
        automatic_deletion_enabled: false,
        decision_table: RETENTION_DECISION_TABLE,
        results
      }
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};
