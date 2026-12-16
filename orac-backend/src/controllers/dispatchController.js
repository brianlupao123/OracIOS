import { hasPermission, requirePermission, roles } from "../permissions.js";
import { dispatchHasActiveInvoice, INVOICED_DISPATCH_MESSAGE } from "../dispatchFreeze.js";
import { applyStockChange, readIdempotencyKey, requestFingerprint, findIdempotentRecord, publicMovement } from "../inventoryLedger.js";
import { dispatchSupervisors, reviewBlockedReason } from "../timesheetReview.js";
import { createHash } from "node:crypto";
import { isEligibleForDb } from "../timesheetEligibility.js";
import {
  TIMESHEET_VERSION, normaliseBreakdown, validateTimes, isTimesheetV2, employeeSignoffMissing, classifyTimesheet, isIsoDate
} from "../timesheetModel.js";
import { v5Enabled } from "../v5CommercialWorkflow.js";
import { v5SupervisorAssignmentRefusal } from "../v5SignatureEvidence.js";
import { calculatePurchaseOrderEvidenceValue } from "../store.js";
import { invoiceReadinessBlock, invoiceReadinessSummary } from "../invoiceReadiness.js";
import { checkMineInductionGate } from "../services/expiryWatcherService.js";
import { isDispatchInSalesPortfolio } from "./coreController.js";
import {
  PAPER_SOURCE, isPaperEntry, paperEntryCreateRefusal, stampPaperEntry, salesOwnPaperEntryRefusal, paperEntryUpdateRefusal, applyPaperEntryUpdate
} from "../paperEntry.js";

import { applyPaperFile } from "../paperFiles.js";
import { isAssignedToDispatch } from "../dispatchAssignment.js";
import { deriveSessions } from "../attendance/sessions.js";
export { isAssignedToDispatch };

const STAFF_ROLES = [roles.ADMIN, roles.OPERATIONS, roles.SUPERVISOR];
const normName = (v) => String(v || "").toLowerCase().replace(/\s+/g, " ").trim();

// Same worker identity: a linked Technician id, or (contractors without an
// account) a normalised name.
const sameWorker = (a, b) => (a.technician_id && b.technician_id ? a.technician_id === b.technician_id
  : !a.technician_id && !b.technician_id && normName(a.worker_name) !== "" && normName(a.worker_name) === normName(b.worker_name));

function validateAttendanceEvidenceLinks(db, evidenceIds, { technicianId, dispatchId, workDate, isContractor }) {
  if (evidenceIds === undefined) return { ok: true, ids: undefined };
  const unique = [...new Set((evidenceIds || []).map((id) => String(id).trim()).filter(Boolean))];
  if (unique.length === 0) return { ok: true, ids: [] };
  if (isContractor || !technicianId) {
    return { ok: false, message: "Attendance badge events can only be linked to a Timesheet for a Technician account." };
  }
  const matchingSessions = deriveSessions(db, { technicianId })
    .filter((session) => session.dispatch_card_id === dispatchId && session.site_date === workDate);
  const allowedIds = new Set(matchingSessions.flatMap((session) => [session.clock_in?.id, session.clock_out?.id]));
  for (const evId of unique) {
    if (!allowedIds.has(evId)) {
      return { ok: false, message: "Attendance evidence does not belong to this Technician, Job Card and work date." };
    }
  }
  return { ok: true, ids: unique };
}

// Content fingerprint for idempotent replay (offline sync): same key + same
// content returns the original record; same key + different content is a 409.
function timesheetFingerprint(dispatchId, technicianId, body) {
  return createHash("sha256").update(JSON.stringify([
    dispatchId, technicianId, body.worker_name || "", body.work_date || "", body.activity, body.hours_breakdown || body.hours, body.quote_line_id || "",
    body.start_time || "", body.end_time || "", body.materials_used || [], body.outcomes || "", body.signatures || {}, body.signed_copy_image ? "img" : "", body.submit === true,
    body.attendance_evidence_ids || [],
    ...(body.source ? [body.source, body.client_paper_reference || "", body.signatory_name_on_paper || "", body.scan_reference || "", body.scan_hash || ""] : []),
    ...(body.paper_file_id ? [body.paper_file_id] : [])
  ])).digest("hex");
}

// Applies the v2 fields (breakdown, times, materials, worker, sign-off) to a
// record. Returns an error string or null. Never trusts a client-sent total.
function applyTimesheetFields(record, body, actor, { creating }) {
  if (body.hours_breakdown !== undefined) {
    const parsed = normaliseBreakdown(body.hours_breakdown);
    if (!parsed.ok) return parsed.error;
    if (body.hours !== undefined && Math.abs(Number(body.hours) - parsed.total) > 0.001) return `Hours (${body.hours}) must equal Normal + 1.5 + 2.0 (${parsed.total}).`;
    record.hours_breakdown = parsed.breakdown;
    record.hours = parsed.total;
    record.timesheet_version = TIMESHEET_VERSION;
  } else if (creating && body.hours !== undefined) {
    // Legacy single-number body: stays a legacy record (no breakdown, not counted in a Worksheet).
    record.hours = body.hours;
  } else if (body.hours !== undefined && !isTimesheetV2(record)) {
    record.hours = body.hours;
  } else if (body.hours !== undefined && isTimesheetV2(record)) {
    return "Send hours_breakdown (Normal, 1.5, 2.0) to change the hours of this Timesheet.";
  }
  for (const key of ["start_time", "end_time"]) if (body[key] !== undefined) record[key] = body[key];
  const timeError = validateTimes(record.start_time, record.end_time);
  if (timeError) return timeError;
  if (body.worker_category !== undefined) record.worker_category = body.worker_category;
  if (body.materials_used !== undefined) record.materials_used = body.materials_used;
  if (body.signed_copy_image !== undefined) record.signed_copy_image = body.signed_copy_image || null;
  if (body.signatures?.employee) {
    const e = body.signatures.employee;
    const prev = record.signatures?.employee || {};
    // The server, not the device, stamps who attested and when.
    const attested = e.attest === true && e.method === "on_device";
    record.signatures = { ...(record.signatures || {}), employee: {
      name: e.name ?? prev.name ?? "", date: e.date ?? prev.date ?? "", method: e.method ?? prev.method,
      ...(attested ? { attested_by: actor.id, attested_at: new Date().toISOString() } : (e.method === "on_device" ? {} : { attested_by: prev.attested_by, attested_at: prev.attested_at }))
    } };
  }
  return null;
}
function getActor(req) {
  return req.db.users.find((u) => u.id === req.user.id);
}

const safePerson = (user) => user ? { id: user.id, name: user.name || null, trade: user.trade || null } : null;

function canReadDispatchJobCard(actor, dispatch, db) {
  if (!hasPermission(actor, "viewDispatchJobCard")) return false;
  if ([roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS].includes(actor.role)) return true;
  if (actor.role === roles.SALES) return isDispatchInSalesPortfolio(dispatch, actor, db);
  return isAssignedToDispatch(actor, dispatch, db);
}

function worksheetSummary(db, dispatchId) {
  const worksheets = (db.field_worksheets || []).filter((item) => item.dispatch_card_id === dispatchId && !item.superseded_by);
  return {
    total: worksheets.length,
    draft: worksheets.filter((item) => item.status === "Draft").length,
    awaiting_client: worksheets.filter((item) => item.status === "Submitted").length,
    awaiting_supervisor: worksheets.filter((item) => item.status === "Client_Acknowledged").length,
    approved: worksheets.filter((item) => isEligibleForDb(db, item)).length,
    returned: worksheets.filter((item) => item.status === "Returned_For_Correction").length,
    attachments: worksheets.reduce((total, item) => total + (Array.isArray(item.evidence_files) ? item.evidence_files.length : 0) + (item.signed_copy_image ? 1 : 0), 0)
  };
}

// A field-safe, read-only projection for the future Job Card screen. It does
// not broaden existing mutation permissions or calculate financial values in
// the UI. Amounts, stock costs, supplier data and audit event bodies stay out
// of this response.
export const getDispatchJobCard = (req, res) => {
  const actor = getActor(req);
  const job = req.db.dispatch_cards.find((item) => item.id === req.params.id);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!canReadDispatchJobCard(actor, job, req.db)) {
    return res.status(403).json({ success: false, message: "This role may view only an authorized dispatch job card." });
  }

  const quote = (req.db.quotes || []).find((item) => item.id === job.quotation_id) || null;
  const po = (req.db.purchase_orders || []).find((item) => item.id === job.purchase_order_id) ||
    (req.db.purchase_orders || []).find((item) => item.quotation_id === job.quotation_id) || null;
  const client = quote ? (req.db.clients || []).find((item) => item.id === quote.client_id) || null : null;
  const materials = (req.db.material_usage || []).filter((item) => item.dispatch_card_id === job.id);
  const trackedMaterialIds = new Set(materials.map((item) => item.catalog_item_id).filter(Boolean));
  const trackedItems = (req.db.stock_items || []).filter((item) => trackedMaterialIds.has(item.catalog_item_id));
  const auditAllowed = hasPermission(actor, "viewAudit");
  const assignedTechnicianIds = new Set([job.assigned_technician_id, ...(job.assigned_technician_ids || [])].filter(Boolean));
  const roster = (req.db.users || []).filter((item) => assignedTechnicianIds.has(item.id) && item.role === roles.TECHNICIAN && item.is_active !== false);
  const alreadyInvoiced = dispatchHasActiveInvoice(req.db, job);
  const invoiceBlock = alreadyInvoiced ? null : invoiceReadinessBlock(req.db, job);

  // S-10 Mine Induction Gate
  const mineSite = job.mine_site || quote?.mine_site || quote?.site_location || job.site_id || "";
  const inductions = req.db.mine_site_inductions || [];
  const inductionChecks = roster.map((tech) => {
    if (!mineSite) return { technician_id: tech.id, technician_name: tech.name, status: "NOT_APPLICABLE", message: "No mine site specified" };
    const check = checkMineInductionGate(inductions, tech.id, mineSite, job.scheduled_start || new Date().toISOString());
    return {
      technician_id: tech.id,
      technician_name: tech.name,
      allowed: check.allowed,
      code: check.code,
      message: check.reason,
      status: check.allowed ? "PASSED" : "BLOCKED"
    };
  });
  const inductionOverall = inductionChecks.length === 0 ? "NO_ROSTER" : inductionChecks.every((c) => c.status === "PASSED" || c.status === "NOT_APPLICABLE") ? "PASSED" : "BLOCKED";

  // S-11 Pre-Dispatch PPE Checklist
  const ppeList = (req.db.pre_dispatch_ppe_checklists || []).filter((item) => item.dispatch_card_id === job.id);
  const passedPpe = ppeList.find((item) => item.status === "PASSED");

  // S-12 Vehicle VID Roadworthiness Gate
  const vehicleTrips = (req.db.vehicle_dispatches || []).filter((item) => item.dispatch_card_id === job.id);
  const activeTrip = vehicleTrips.find((t) => t.status === "ACTIVE") || vehicleTrips[vehicleTrips.length - 1];
  let vehicleGate = { status: "NOT_ASSIGNED", message: "No vehicle assigned to dispatch" };
  if (activeTrip) {
    const veh = (req.db.vehicles || []).find((v) => v.id === activeTrip.vehicle_id);
    const today = new Date().toISOString().slice(0, 10);
    if (veh) {
      const vidExpired = veh.vid_expiry_date && veh.vid_expiry_date < today;
      vehicleGate = {
        status: vidExpired ? "VID_EXPIRED" : "PASSED",
        plate_number: veh.plate_number,
        vid_expiry_date: veh.vid_expiry_date || null,
        trip_number: activeTrip.trip_number
      };
    }
  }

  res.json({
    success: true,
    data: {
      safety_gates: {
        mine_induction: {
          site_name: mineSite || "Unspecified",
          status: inductionOverall,
          checks: inductionChecks
        },
        ppe_checklist: {
          status: passedPpe ? "PASSED" : "PENDING_SIGN_OFF",
          checklist_number: passedPpe?.checklist_number || null,
          inspected_at: passedPpe?.inspected_at || null
        },
        vehicle_vid: {
          status: vehicleGate.status,
          plate_number: vehicleGate.plate_number || null,
          vid_expiry_date: vehicleGate.vid_expiry_date || null
        }
      },
      identity: {
        id: job.id,
        dispatch_number: job.dispatch_number || null,
        status: job.status || null,
        scheduled_start: job.scheduled_start || null,
        site_id: job.site_id || null,
        client: client ? { id: client.id, name: client.name || null } : null,
        // RATE-1: read-only here. No hours, overtime, or billing calculation reads this field.
        schedule_window: job.schedule_window || null
      },
      workflow: {
        quotation: quote ? { id: quote.id, quote_number: quote.quote_number || null, status: quote.status || null } : null,
        purchase_order: po ? { id: po.id, po_reference: po.po_reference || null, status: po.status || null } : null
      },
      assignment: {
        assigned_supervisor: safePerson((req.db.users || []).find((item) => item.id === job.assigned_supervisor_id)),
        roster_count: roster.length,
        roster: [roles.ADMIN, roles.MANAGEMENT, roles.OPERATIONS, roles.SUPERVISOR, roles.SALES].includes(actor.role) ? roster.map(safePerson) : []
      },
      evidence_summary: {
        timesheets: worksheetSummary(req.db, job.id),
        material_usage: {
          count: materials.length,
          tracked_item_count: trackedItems.length,
          low_stock_count: trackedItems.filter((item) => Number(item.quantity_on_hand) <= Number(item.reorder_level ?? 0)).length
        },
        audit: auditAllowed ? { available: true, event_count: (req.db.audit_logs || []).filter((item) => item.entity_type === "dispatch_card" && item.entity_id === job.id).length } : { available: false }
      },
      exceptions: {
        started_before_po: Boolean(job.started_before_po || po?.started_before_po),
        already_invoiced: alreadyInvoiced,
        invoice_readiness: invoiceBlock ? { code: invoiceBlock.code, message: invoiceBlock.message } : null
      },
      capabilities: {
        can_create_timesheet: hasPermission(actor, "createWorksheet"),
        can_log_material_usage: hasPermission(actor, "addMaterials"),
        can_manage_roster: hasPermission(actor, "dispatch"),
        can_assign_supervisor: hasPermission(actor, "assignDispatchSupervisor"),
        can_manage_schedule_window: hasPermission(actor, "manageDispatchScheduleWindow")
      }
    }
  });
};

// Commercial read model: it explains the server's existing invoice gate but
// never creates, amends, or issues an invoice.
export const getDispatchInvoiceReadiness = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "viewInvoiceReadiness");
  const job = req.db.dispatch_cards.find((item) => item.id === req.params.id);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  return res.json({ success: true, data: invoiceReadinessSummary(req.db, job) });
};

// Roster assignment (Chat D continuation). Source-proven gap: nothing in the
// runtime code path ever wrote assigned_technician_id/assigned_technician_ids
// — it was only ever populated in curated demo data. Every real technician
// only gained dispatch access retroactively, once an Admin/Operations user
// created a worksheet naming them, which is also the only way the kiosk
// roster (kioskController.rosterIds) could ever see them. There was no way
// for Operations to roster a technician to a dispatch before any worksheet
// existed. This endpoint is the single, explicit, server-controlled place
// that does that; it does not change who may create/submit/approve a
// worksheet, and it does not touch stock, invoicing, or client
// acknowledgement.
export const assignRosterTechnician = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "dispatch");

  const dispatchId = req.params.id;
  const job = req.db.dispatch_cards.find((item) => item.id === dispatchId);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireAssignedDispatch(actor, job, req.db, res)) return;
  if (dispatchHasActiveInvoice(req.db, job)) {
    return res.status(409).json({ success: false, message: INVOICED_DISPATCH_MESSAGE });
  }

  const technicianId = req.body.technician_id;
  const technician = req.db.users.find((user) => user.id === technicianId && user.role === roles.TECHNICIAN);
  if (!technician) return res.status(400).json({ success: false, message: "A valid, active Technician is required." });
  if (!technician.is_active) return res.status(400).json({ success: false, message: "Cannot roster an inactive Technician." });

  if (!Array.isArray(job.assigned_technician_ids)) job.assigned_technician_ids = [];
  if (job.assigned_technician_ids.includes(technicianId)) {
    return res.json({ success: true, data: job, message: "Technician is already on this dispatch's roster." });
  }

  const before = { ...job, assigned_technician_ids: [...job.assigned_technician_ids] };
  job.assigned_technician_ids.push(technicianId);
  req.store.audit(req.db, actor, "dispatch_card", job.id, "ROSTER_TECHNICIAN_ASSIGNED", before, job);

  res.json({ success: true, data: job });
};

export const assignDispatchSupervisor = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "assignDispatchSupervisor");

  const job = req.db.dispatch_cards.find((item) => item.id === req.params.id);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireAssignedDispatch(actor, job, req.db, res)) return;
  if (dispatchHasActiveInvoice(req.db, job)) {
    return res.status(409).json({ success: false, message: INVOICED_DISPATCH_MESSAGE });
  }

  const supervisor = req.db.users.find((user) => user.id === req.body.supervisor_id && user.role === roles.SUPERVISOR);
  if (!supervisor) return res.status(400).json({ success: false, message: "A valid Supervisor is required." });
  if (supervisor.is_active === false) return res.status(400).json({ success: false, message: "Cannot assign an inactive Supervisor." });
  const separationRefusal = v5SupervisorAssignmentRefusal(req.db, job, supervisor); // dark: null unless V5 is enabled for this quotation
  if (separationRefusal) return res.status(409).json({ success: false, code: "V5_SUPERVISOR_SEPARATION", message: separationRefusal });
  if (job.assigned_supervisor_id === supervisor.id) {
    return res.json({ success: true, data: job, message: "This Supervisor is already assigned to the dispatch." });
  }

  const before = { ...job };
  job.assigned_supervisor_id = supervisor.id;
  req.store.audit(req.db, actor, "dispatch_card", job.id, "DISPATCH_SUPERVISOR_ASSIGNED", before, job);
  res.json({ success: true, data: job });
};

export const getDispatchRoster = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "viewDispatchRoster");
  const job = req.db.dispatch_cards.find((item) => item.id === req.params.id);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireAssignedDispatch(actor, job, req.db, res)) return;
  const onRoster = new Set([...(job.assigned_technician_ids || []), job.assigned_technician_id].filter(Boolean));
  for (const worksheet of req.db.field_worksheets || []) {
    if (worksheet.dispatch_card_id === job.id && worksheet.technician_id) onRoster.add(worksheet.technician_id);
  }
  const technicians = req.db.users
    .filter((user) => user.role === roles.TECHNICIAN && user.is_active)
    .map(({ id, name, trade }) => ({ id, name, trade: trade || null, on_roster: onRoster.has(id) }));
  const assignedSupervisorIds = new Set(dispatchSupervisors(req.db, job).map((user) => user.id));
  const supervisors = [roles.ADMIN, roles.OPERATIONS].includes(actor.role)
    ? req.db.users.filter((user) => user.role === roles.SUPERVISOR && user.is_active !== false)
      .map((user) => ({ id: user.id, name: user.name || null, assigned: assignedSupervisorIds.has(user.id) }))
    : undefined;
  res.json({
    success: true,
    data: {
      dispatch: { id: job.id, dispatch_number: job.dispatch_number || null, review_blocked_reason: reviewBlockedReason(req.db, job) },
      technicians,
      ...(supervisors ? { supervisors } : {})
    }
  });
};

function requireAssignedDispatch(actor, dispatch, db, res) {
  if (isAssignedToDispatch(actor, dispatch, db)) return true;
  res.status(403).json({ success: false, message: "This role may work only on an assigned dispatch." });
  return false;
}

// Timesheet create/update/submit only. The Sales Desk keys in signed paper for dispatches in its own
// commercial portfolio; every other role keeps the unchanged assigned-dispatch rule.
export function worksheetDispatchRefusal(actor, dispatch, db) {
  if (actor.role === roles.SALES) {
    return isDispatchInSalesPortfolio(dispatch, actor, db) ? null : "Sales may enter paper timesheets only for dispatches in their own portfolio.";
  }
  return isAssignedToDispatch(actor, dispatch, db) ? null : "This role may work only on an assigned dispatch.";
}
function requireWorksheetDispatchAccess(actor, dispatch, db, res) {
  const message = worksheetDispatchRefusal(actor, dispatch, db);
  if (message) res.status(403).json({ success: false, message });
  return !message;
}

export const dispatchClientId = (db, dispatch) =>
  (db.quotes || []).find((item) => item.id === dispatch.quotation_id)?.client_id || dispatch.client_id || null;

// V5 never stores a rate on a Timesheet. Instead, its daily source record
// points to one priced quotation line on the same dispatch. The invoice layer
// can later price verified hours from that controlled commercial record.
function v5QuoteLineForWorksheet(db, dispatch, quoteLineId) {
  const quote = (db.quotes || []).find((item) => item.id === dispatch.quotation_id);
  if (!v5Enabled() || !quote?.v5_commercial_workflow) return { required: false, line: null };
  if (!quoteLineId) return { required: true, error: "A V5 Timesheet must select a quotation labour line." };
  const line = (db.quote_lines || []).find((item) => item.id === quoteLineId && item.quotation_id === quote.id);
  if (!line) return { required: true, error: "The selected quotation line does not belong to this dispatch's quotation." };
  return { required: true, line };
}

export const addTimesheet = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "addTimesheet");
  
  const dispatchId = req.params.id;
  const job = req.db.dispatch_cards.find((item) => item.id === dispatchId);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireAssignedDispatch(actor, job, req.db, res)) return;
  if (dispatchHasActiveInvoice(req.db, job)) return res.status(409).json({ success: false, message: INVOICED_DISPATCH_MESSAGE });

  const body = req.body;

  // Timesheet-evidence traceability (Chat D continuation). Source-proven gap:
  // this endpoint feeds db.timesheets, which is what createInvoice's
  // laborTotal actually bills (see stateMachine.js) — but nothing here ever
  // checked that a Technician's billed hours corresponded to the
  // Technician -> Supervisor field_worksheet evidence chain that the rest of
  // this system already builds and enforces (createWorksheet ->
  // submitWorksheet -> reviewWorksheet). A Technician logging their own time
  // must reference a Supervisor-approved worksheet for this same dispatch;
  // billable hours can no longer exist with zero trace back to reviewed
  // field evidence. This does not change the rate/amount formula, and it
  // does not invent a client-acknowledgement mechanism — see
  // CONTINUATION_NOTE.md for why non-Technician roles and the separate
  // kiosk batch path are deliberately left as owner decisions rather than
  // guessed at here.
  if (actor.role === roles.TECHNICIAN) {
    const worksheetId = body.source_worksheet_id;
    if (!worksheetId) {
      return res.status(400).json({
        success: false,
        message: "A Technician's timesheet entry must reference a Supervisor-approved timesheet (source_worksheet_id)."
      });
    }
    const worksheet = req.db.field_worksheets.find((item) => item.id === worksheetId);
    if (!worksheet || worksheet.dispatch_card_id !== dispatchId || worksheet.technician_id !== actor.id) {
      return res.status(400).json({
        success: false,
        message: "source_worksheet_id must reference the Technician's own timesheet on this dispatch."
      });
    }
    if (!isEligibleForDb(req.db, worksheet)) {
      return res.status(409).json({
        success: false,
        message: `Timesheet entry blocked: timesheet ${worksheetId} is '${worksheet.status}', not Supervisor-approved yet.`
      });
    }
    const alreadyLogged = (req.db.timesheets || [])
      .filter((item) => item.source_worksheet_id === worksheetId)
      .reduce((sum, item) => sum + Number(item.hours_logged || 0), 0);
    if (alreadyLogged + Number(body.hours_logged) > Number(worksheet.hours || 0)) {
      return res.status(409).json({
        success: false,
        message: `Timesheet entry blocked: ${alreadyLogged + Number(body.hours_logged)} hours would exceed the ${Number(worksheet.hours || 0)} hours the Supervisor approved on timesheet ${worksheetId}.`
      });
    }
  }

  const entry = {
    id: req.store.id("ts"),
    dispatch_card_id: dispatchId,
    user_id: actor.id,
    source_worksheet_id: body.source_worksheet_id || null,
    work_date: body.work_date || new Date().toISOString().slice(0, 10),
    hours_logged: body.hours_logged,
    hourly_rate: body.hourly_rate,
    notes: String(body.notes || "").trim()
  };
  
  req.db.timesheets.push(entry);
  req.store.recalculateVariance(req.db, job.purchase_order_id);
  req.store.audit(req.db, actor, "timesheet", entry.id, "TIMESHEET_ADDED", null, entry);
  
  res.json({ success: true, data: entry });
};

export const addMaterialUsage = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "addMaterials");
  
  const dispatchId = req.params.id;
  const job = req.db.dispatch_cards.find((item) => item.id === dispatchId);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireAssignedDispatch(actor, job, req.db, res)) return;
  if (dispatchHasActiveInvoice(req.db, job)) return res.status(409).json({ success: false, message: INVOICED_DISPATCH_MESSAGE });

  const body = req.body;

  // Stock impact is server-determined, never a caller-supplied toggle. If the
  // usage names a catalog_item_id that resolves to a tracked stock_item, the
  // deduction is mandatory and atomic with the usage record: either both are
  // written or neither is. (Chat D fix — the previous `deduct_stock` boolean
  // let a caller record material usage against a tracked item while choosing
  // not to move stock, so the ledger silently drifted from the truth.)
  let stockItem = null;
  if (body.catalog_item_id && req.db.stock_items) {
    stockItem = req.db.stock_items.find((s) => s.catalog_item_id === body.catalog_item_id) || null;
  }

  // Duplicate-submission protection (double click, retry after a timeout). Same
  // user + same key + same payload returns the usage already recorded and does
  // NOT deduct again; same key with a different payload is refused.
  const keyResult = readIdempotencyKey(req);
  if (keyResult.error) return res.status(400).json({ success: false, message: keyResult.error });
  const fingerprint = requestFingerprint({
    dispatch_card_id: dispatchId,
    catalog_item_id: body.catalog_item_id || null,
    description: body.description,
    quantity_used: Number(body.quantity_used),
    unit_cost: Number(body.unit_cost),
    unit_of_measure: body.unit_of_measure || null,
    override_negative: Boolean(body.override_negative)
  });
  const prior = findIdempotentRecord(req.db.material_usage, actor.id, keyResult.key, fingerprint, "created_by");
  if (prior.kind === "conflict") {
    return res.status(409).json({ success: false, message: "This idempotency key was already used for different material usage." });
  }
  if (prior.kind === "replay") {
    const { idempotency_fingerprint, ...replayed } = prior.record;
    const priorMovement = (req.db.stock_movements || []).find((m) => m.reference_type === "material_usage" && m.reference_id === prior.record.id);
    return res.json({
      success: true,
      idempotent_replay: true,
      data: replayed,
      ...(priorMovement && stockItem ? { stock_deducted: { item: stockItem.item_code, quantity: priorMovement.quantity, remaining: stockItem.quantity_on_hand, is_low_stock: stockItem.quantity_on_hand <= (stockItem.reorder_level ?? 0) } } : {})
    });
  }

  // Unit safety: when the caller states a unit for a tracked item it must be the
  // item's own unit. Quantities are never converted or silently reinterpreted.
  if (stockItem && body.unit_of_measure
      && String(body.unit_of_measure).trim().toLowerCase() !== String(stockItem.unit_of_measure).trim().toLowerCase()) {
    return res.status(409).json({ success: false, message: `Unit mismatch: this item is stocked in ${stockItem.unit_of_measure}, not ${body.unit_of_measure}. Quantities are never converted automatically.` });
  }

  const usage = {
    id: req.store.id("mu"),
    dispatch_card_id: dispatchId,
    catalog_item_id: body.catalog_item_id || null,
    description: body.description,
    quantity_used: body.quantity_used,
    unit_cost: body.unit_cost,
    total_cost: body.quantity_used * body.unit_cost,
    created_by: actor.id,
    idempotency_key: keyResult.key,
    idempotency_fingerprint: keyResult.key ? fingerprint : null
  };

  // Every stock exit uses the shared ledger. Keep Chat D's fail-closed
  // behavior: neither material usage nor stock is recorded when this rejects.
  //
  // The usage record is registered BEFORE the movement is built so the ledger's
  // reference label can resolve it ("Material usage on dispatch JOB-x") instead
  // of reading "(not found)"; it is removed again if the deduction is refused,
  // so the all-or-nothing guarantee is unchanged (handlers are synchronous).
  let stockResult = null;
  if (stockItem) {
    req.db.material_usage.push(usage);

    // Single-deduction custody guard: check if stock was already deducted via Store Issue Voucher (SIV)
    const issuedSivs = (req.db.store_issue_vouchers || []).filter((siv) => siv.dispatch_card_id === dispatchId);
    let totalIssuedBySiv = 0;
    for (const siv of issuedSivs) {
      for (const it of siv.items || []) {
        if (it.stock_item_id === stockItem.id || it.item_code === stockItem.item_code) {
          totalIssuedBySiv += Number(it.quantity_issued || 0);
        }
      }
    }

    const priorUsage = (req.db.material_usage || [])
      .filter((u) => u.dispatch_card_id === dispatchId && u.id !== usage.id && u.catalog_item_id === body.catalog_item_id)
      .reduce((sum, u) => sum + Number(u.quantity_used || 0), 0);

    const availableFromSiv = Math.max(0, totalIssuedBySiv - priorUsage);
    const unissuedQuantity = Math.max(0, Number(body.quantity_used) - availableFromSiv);

    if (unissuedQuantity > 0) {
      stockResult = applyStockChange({
        store: req.store,
        db: req.db,
        stockItem,
        movementType: "out",
        requestedQuantity: unissuedQuantity,
        reason: `Worksheet material usage - dispatch ${job.dispatch_number}`,
        referenceId: usage.id,
        referenceType: "material_usage",
        overrideNegative: body.override_negative,
        idempotencyKey: keyResult.key,
        idempotencyFingerprint: keyResult.key ? fingerprint : null,
        actor
      });
      if (!stockResult.ok) {
        req.db.material_usage.splice(req.db.material_usage.indexOf(usage), 1);
        return res.status(stockResult.status).json({ success: false, message: stockResult.message });
      }
    } else {
      // 100% of the material was already deducted from central stock at SIV issuance.
      // Record custody tracking on the usage record without a second central stock deduction.
      usage.siv_custody_drawn = Number(body.quantity_used);
    }
  } else {
    req.db.material_usage.push(usage);
  }

  req.store.recalculateVariance(req.db, job.purchase_order_id);
  // The payload fingerprint is internal bookkeeping: never audited, never returned.
  const { idempotency_fingerprint: _omitFingerprint, ...usageForResponse } = usage;
  req.store.audit(req.db, actor, "material_usage", usage.id, "MATERIAL_USAGE_ADDED", null, usageForResponse);

  if (!stockResult) {
    return res.json({
      success: true,
      data: usageForResponse,
      ...(stockItem && usage.siv_custody_drawn ? {
        stock_deducted: {
          item: stockItem.item_code,
          quantity: 0,
          siv_custody_drawn: usage.siv_custody_drawn,
          remaining: stockItem.quantity_on_hand,
          is_low_stock: stockItem.quantity_on_hand <= (stockItem.reorder_level ?? 0)
        }
      } : {})
    });
  }

  req.store.audit(req.db, actor, "stock_movement", stockResult.movement.id, "STOCK_DEDUCTED_VIA_WORKSHEET", stockResult.before, { ...stockResult.stockItem, movement: publicMovement(stockResult.movement) });

  return res.json({
    success: true,
    data: usageForResponse,
    stock_deducted: {
      item: stockResult.stockItem.item_code,
      quantity: stockResult.movement.quantity,
      remaining: stockResult.stockItem.quantity_on_hand,
      is_low_stock: stockResult.stockItem.quantity_on_hand <= (stockResult.stockItem.reorder_level ?? 0)
    }
  });
};

// Read-only, dispatch-scoped material availability. Field roles do not get a
// general stock_items/catalog listing (see collectionGuards in
// coreController.js — that is a deliberate separation-of-duties boundary,
// not a bug, and is out of Chat D's scope to widen). This endpoint instead
// answers "what material is linked to THIS dispatch, and is it low/out of
// stock" using only tracked items already used on a dispatch the actor is
// assigned to, trimmed to the fields a field role needs to see what blocks
// completion (no unit_cost, no supplier data).
export const getDispatchMaterialStatus = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "addMaterials");

  const dispatchId = req.params.id;
  const job = req.db.dispatch_cards.find((item) => item.id === dispatchId);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireAssignedDispatch(actor, job, req.db, res)) return;

  const usageForDispatch = (req.db.material_usage || []).filter((entry) => entry.dispatch_card_id === dispatchId);
  const catalogItemIds = [...new Set(usageForDispatch.map((entry) => entry.catalog_item_id).filter(Boolean))];

  const items = catalogItemIds
    .map((catalogItemId) => {
      const stockItem = (req.db.stock_items || []).find((s) => s.catalog_item_id === catalogItemId);
      if (!stockItem) return null;
      const usedQuantity = usageForDispatch
        .filter((entry) => entry.catalog_item_id === catalogItemId)
        .reduce((sum, entry) => sum + Number(entry.quantity_used || 0), 0);
      return {
        catalog_item_id: catalogItemId,
        item_code: stockItem.item_code,
        item_name: stockItem.item_name,
        unit_of_measure: stockItem.unit_of_measure,
        quantity_on_hand: stockItem.quantity_on_hand,
        is_low_stock: stockItem.quantity_on_hand <= (stockItem.reorder_level ?? 0),
        used_on_this_dispatch: usedQuantity
      };
    })
    .filter(Boolean);

  res.json({ success: true, data: items });
};

export const createWorksheet = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "createWorksheet");
  const result = prepareWorksheet(req, actor, req.params.id, req.body);
  if (result.refusal) {
    const { status, ...refusal } = result.refusal;
    return res.status(status).json({ success: false, ...refusal });
  }
  if (result.replayed) return res.json({ success: true, data: result.worksheet, replayed: true });
  addPreparedWorksheet(req, actor, result.worksheet);
  res.json({ success: true, data: result.worksheet });
};

export function addPreparedWorksheet(req, actor, worksheet) {
  req.db.field_worksheets.push(worksheet);
  req.store.audit(req.db, actor, "field_worksheet", worksheet.id, worksheet.status === "Submitted" ? "WORKSHEET_SUBMITTED" : "WORKSHEET_CREATED", null, worksheet);
}

/**
 * Every check for one new Timesheet, without saving it. Used for a single entry and for each row of a crew sheet.
 * `pending` holds the rows of the same sheet that are already checked, so a repeated row is refused as well.
 * Returns { refusal: { status, code?, message } }, { worksheet, replayed: true } or { worksheet }.
 */
export function prepareWorksheet(req, actor, dispatchId, body, pending = []) {
  const refuse = (status, message, code, extra) => ({ refusal: { status, ...(code ? { code } : {}), message, ...extra } });
  const job = req.db.dispatch_cards.find((item) => item.id === dispatchId);
  if (!job) return refuse(404, "Dispatch card not found.");
  const accessRefusal = worksheetDispatchRefusal(actor, job, req.db);
  if (accessRefusal) return refuse(403, accessRefusal);

  // Sales Desk paper entry: Sales enters signed paper under its own account, never as a Supervisor.
  const paperError = paperEntryCreateRefusal(actor, body);
  if (paperError) return refuse(400, paperError, "PAPER_ENTRY_INVALID");
  const isPaperEntryRequest = body.source === PAPER_SOURCE;
  if (isPaperEntryRequest && body.hours_breakdown === undefined) {
    return refuse(400, "A paper entry must give Normal, 1.5 and 2.0 hours exactly as written on the paper.", "PAPER_ENTRY_INVALID");
  }
  const isContractorOnBehalf = body.worker_type === "contractor" && !body.technician_id && (STAFF_ROLES.includes(actor.role) || actor.role === roles.SALES);
  if (isContractorOnBehalf && !String(body.worker_name || "").trim()) {
    return refuse(400, "A contractor name is required when entering a Timesheet for a contractor without an account.");
  }
  // Office staff typing signed paper are never the worker: the paper names the Technician (or contractor), so
  // they must say who. (A Supervisor's paper entry always failed before, because it looked up the Supervisor.)
  const technicianId = isContractorOnBehalf ? null : (actor.role === roles.SALES || (isPaperEntryRequest && actor.role !== roles.TECHNICIAN)
    ? (body.technician_id || null)
    : [roles.ADMIN, roles.OPERATIONS].includes(actor.role)
      ? (body.technician_id || job.assigned_technician_id || (job.assigned_technician_ids || [])[0])
      : actor.id);
  const technician = technicianId ? req.db.users.find((user) => user.id === technicianId && user.role === roles.TECHNICIAN) : null;
  if (!technician && !isContractorOnBehalf) return refuse(400, "A valid Technician is required for a timesheet.");
  const quoteLine = v5QuoteLineForWorksheet(req.db, job, body.quote_line_id);
  if (quoteLine.error) return refuse(400, quoteLine.error);
  const attendanceCheck = validateAttendanceEvidenceLinks(req.db, body.attendance_evidence_ids, {
    technicianId, dispatchId, workDate: body.work_date, isContractor: isContractorOnBehalf
  });
  if (!attendanceCheck.ok) return refuse(400, attendanceCheck.message);

  // Offline sync: a retried create with the same reference never makes a second record.
  const requestId = body.client_request_id ? String(body.client_request_id) : null;
  const fingerprint = timesheetFingerprint(dispatchId, technicianId, body);
  if (requestId) {
    const prior = (req.db.field_worksheets || []).find((w) => w.created_by === actor.id && w.client_request_id === requestId);
    if (prior) {
      if (prior.client_payload_hash !== fingerprint) return refuse(409, "This submission reference was already used with different content. Start a new Timesheet.");
      return { worksheet: prior, replayed: true };
    }
  }
  const worksheet = {
    id: req.store.id("ws"),
    dispatch_card_id: dispatchId,
    technician_id: technicianId,
    technician_trade: technician?.trade || null,
    quote_line_id: quoteLine.line?.id || null,
    worker_type: isContractorOnBehalf ? "contractor" : (body.worker_type || "technician"),
    worker_name: isContractorOnBehalf ? String(body.worker_name).trim() : (technician?.name || null),
    worker_category: body.worker_category || technician?.trade || "",
    work_date: body.work_date || new Date().toISOString().slice(0, 10),
    activity: body.activity,
    hours: body.hours,
    tools_used: String(body.tools_used || "").trim(),
    materials_used: body.materials_used || [],
    outcomes: String(body.outcomes || "").trim(),
    challenges: String(body.challenges || "").trim(),
    evidence_files: body.evidence_files || [],
    status: body.submit ? "Submitted" : "Draft",
    submitted_by: body.submit ? actor.id : null,
    supervisor_comment: "",
    approved_by: null,
    approved_at: null,
    created_by: actor.id,
    created_at: new Date().toISOString(),
    submitted_at: body.submit ? new Date().toISOString() : null,
    updated_at: new Date().toISOString()
  };

  const fieldError = applyTimesheetFields(worksheet, body, actor, { creating: true });
  if (fieldError) return refuse(400, fieldError);
  // created_by stays the real actor (set above); this adds source, capture_method and the paper evidence block.
  if (isPaperEntryRequest) stampPaperEntry(worksheet, actor, body, worksheet.created_at);
  if (isTimesheetV2(worksheet)) {
    if (!isIsoDate(worksheet.work_date)) return refuse(400, "Work date must be a valid date (YYYY-MM-DD).");
    // One worker + one date + one dispatch = one Timesheet. A second one is refused, not merged.
    const dup = [...(req.db.field_worksheets || []), ...pending].find((w) => isTimesheetV2(w) && !w.superseded_by && w.dispatch_card_id === dispatchId
      && w.work_date === worksheet.work_date && sameWorker(w, worksheet));
    if (dup) return refuse(409, `A Timesheet for this worker, date and dispatch already exists (${dup.id}, ${dup.status}). Open and edit it, or revise it if it is already acknowledged or approved.`, "DUPLICATE_TIMESHEET", { existing_id: dup.id });
  }
  const paperFileError = applyPaperFile(req.db, req.store, actor, worksheet, body, dispatchClientId(req.db, job));
  if (paperFileError) return refuse(400, paperFileError, "PAPER_FILE_INVALID");
  if (isTimesheetV2(worksheet)) {
    if (body.submit) {
      const missing = employeeSignoffMissing(worksheet);
      if (missing.length) return refuse(400, `The worker's sign-off is incomplete (${missing.join(", ")}).`, "SIGNOFF_INCOMPLETE");
    }
    worksheet.client_request_id = requestId;
    worksheet.client_payload_hash = requestId ? fingerprint : null;
    worksheet.captured_offline_at = body.captured_offline_at || null;
    worksheet.synced_at = body.captured_offline_at ? worksheet.created_at : null;
    if (attendanceCheck.ids !== undefined) worksheet.attendance_evidence_ids = attendanceCheck.ids;
    worksheet.server_checks = classifyTimesheet(worksheet);
  }
  return { worksheet };
}

// A saved Timesheet keeps its worker. A request that names someone else is refused, never accepted and ignored.
function workerChangeRefusal(worksheet, body) {
  const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
  const changes = (body.technician_id !== undefined && (body.technician_id || null) !== (worksheet.technician_id || null))
    || (body.worker_type !== undefined && body.worker_type !== (worksheet.worker_type || "technician"))
    || (body.worker_name !== undefined && !worksheet.technician_id && !same(body.worker_name, worksheet.worker_name));
  if (!changes) return null;
  return "The worker on a saved Timesheet cannot be changed. Nothing was saved."
    + (isPaperEntry(worksheet) && worksheet.status === "Draft" ? " Remove this draft under Paper drafts to send, then enter it for the correct worker." : "");
}

export const updateWorksheet = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "createWorksheet");
  
  const worksheetId = req.params.id;
  const worksheet = req.db.field_worksheets.find((item) => item.id === worksheetId);
  if (!worksheet) return res.status(404).json({ success: false, message: "Timesheet not found." });
  const job = req.db.dispatch_cards.find((item) => item.id === worksheet.dispatch_card_id);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireWorksheetDispatchAccess(actor, job, req.db, res)) return;
  if (actor.role === roles.TECHNICIAN && worksheet.technician_id !== actor.id) {
    return res.status(403).json({ success: false, message: "A Technician may edit only their own worksheet." });
  }
  const salesScope = salesOwnPaperEntryRefusal(actor, worksheet);
  if (salesScope) return res.status(403).json({ success: false, message: salesScope });
  
  if (!["Draft", "Returned_For_Correction"].includes(worksheet.status)) {
    return res.status(400).json({ success: false, message: `Timesheet cannot be edited in ${worksheet.status} status.` });
  }

  const before = { ...worksheet };
  const body = req.body;
  const paperUpdateError = paperEntryUpdateRefusal(worksheet, body);
  if (paperUpdateError) return res.status(400).json({ success: false, code: "PAPER_ENTRY_INVALID", message: paperUpdateError });
  const workerChange = workerChangeRefusal(worksheet, body);
  if (workerChange) return res.status(409).json({ success: false, code: "WORKER_CANNOT_CHANGE", message: workerChange });
  const workDateChanged = body.work_date !== undefined && body.work_date !== worksheet.work_date;
  const attendanceCheck = validateAttendanceEvidenceLinks(req.db,
    body.attendance_evidence_ids ?? (workDateChanged ? worksheet.attendance_evidence_ids : undefined), {
      technicianId: worksheet.technician_id,
      dispatchId: worksheet.dispatch_card_id,
      workDate: body.work_date ?? worksheet.work_date,
      isContractor: worksheet.worker_type === "contractor"
    });
  if (!attendanceCheck.ok) return res.status(400).json({ success: false, message: attendanceCheck.message });
  
  if (body.activity !== undefined) worksheet.activity = body.activity;
  if (body.quote_line_id !== undefined) {
    const quoteLine = v5QuoteLineForWorksheet(req.db, job, body.quote_line_id);
    if (quoteLine.error) return res.status(400).json({ success: false, message: quoteLine.error });
    worksheet.quote_line_id = quoteLine.line?.id || null;
  }
  const updateError = applyTimesheetFields(worksheet, body, actor, { creating: false });
  if (updateError) return res.status(400).json({ success: false, message: updateError });
  applyPaperEntryUpdate(worksheet, body);
  const paperFileError = applyPaperFile(req.db, req.store, actor, worksheet, body, dispatchClientId(req.db, job), before.signed_copy_image);
  if (paperFileError) return res.status(400).json({ success: false, code: "PAPER_FILE_INVALID", message: paperFileError });
  if (isTimesheetV2(worksheet)) worksheet.server_checks = classifyTimesheet(worksheet);
  if (body.tools_used !== undefined) worksheet.tools_used = String(body.tools_used || "").trim();
  if (body.outcomes !== undefined) worksheet.outcomes = String(body.outcomes || "").trim();
  if (body.challenges !== undefined) worksheet.challenges = String(body.challenges || "").trim();
  if (attendanceCheck.ids !== undefined) worksheet.attendance_evidence_ids = attendanceCheck.ids;
  
  worksheet.updated_at = new Date().toISOString();
  req.store.audit(req.db, actor, "field_worksheet", worksheet.id, "WORKSHEET_UPDATED", before, worksheet);
  
  res.json({ success: true, data: worksheet });
};

export const submitWorksheet = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "submitWorksheet");
  
  const worksheetId = req.params.id;
  const worksheet = req.db.field_worksheets.find((item) => item.id === worksheetId);
  if (!worksheet) return res.status(404).json({ success: false, message: "Timesheet not found." });
  const job = req.db.dispatch_cards.find((item) => item.id === worksheet.dispatch_card_id);
  if (!job) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireWorksheetDispatchAccess(actor, job, req.db, res)) return;
  if (actor.role === roles.TECHNICIAN && worksheet.technician_id !== actor.id) {
    return res.status(403).json({ success: false, message: "A Technician may submit only their own worksheet." });
  }
  const refusal = submitPreparedWorksheet(req, actor, worksheet);
  if (refusal) {
    const { status, ...details } = refusal;
    return res.status(status).json({ success: false, ...details });
  }
  res.json({ success: true, data: worksheet });
};

/** Sends one Draft or returned Timesheet to the client. Returns { status, code?, message } when refused, else null. */
export function submitPreparedWorksheet(req, actor, worksheet) {
  const salesScope = salesOwnPaperEntryRefusal(actor, worksheet);
  if (salesScope) return { status: 403, message: salesScope };
  if (!["Draft", "Returned_For_Correction"].includes(worksheet.status)) {
    return { status: 400, message: `Timesheet cannot be submitted from ${worksheet.status}.` };
  }

  if (isTimesheetV2(worksheet)) {
    // A draft started from attendance clock events begins with zero hours; it can only go forward once the
    // reviewer has entered Normal, 1.5 and 2.0 hours.
    const { normal = 0, ot_15 = 0, ot_20 = 0 } = worksheet.hours_breakdown || {};
    if (Number(normal) + Number(ot_15) + Number(ot_20) <= 0) {
      return { status: 400, code: "HOURS_NOT_ENTERED", message: "Enter the Normal, 1.5 and 2.0 hours before submitting this Timesheet." };
    }
    const missing = employeeSignoffMissing(worksheet);
    if (missing.length) return { status: 400, code: "SIGNOFF_INCOMPLETE", message: `The worker's sign-off is incomplete (${missing.join(", ")}). Add it before submitting.` };
  }
  const before = { ...worksheet };
  const nowIso = new Date().toISOString();
  // Auditable resubmission: close the open client-return entry; history is append-only in meaning.
  if (worksheet.status === "Returned_For_Correction" && Array.isArray(worksheet.return_history)) {
    worksheet.return_history = worksheet.return_history.map((h) => (h.resubmitted_at ? h : { ...h, resubmitted_at: nowIso, resubmitted_by: actor.id }));
  }
  worksheet.status = "Submitted";
  worksheet.submitted_by = actor.id;
  worksheet.submitted_at = new Date().toISOString();
  if (isTimesheetV2(worksheet)) worksheet.server_checks = classifyTimesheet(worksheet);
  worksheet.updated_at = new Date().toISOString();
  req.store.audit(req.db, actor, "field_worksheet", worksheet.id, "WORKSHEET_SUBMITTED", before, worksheet);
  return null;
}

export const reviewWorksheet = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "reviewWorksheet");
  
  const worksheetId = req.params.id;
  const worksheet = req.db.field_worksheets.find((item) => item.id === worksheetId);
  if (!worksheet) return res.status(404).json({ success: false, message: "Timesheet not found." });
  const assignedDispatch = req.db.dispatch_cards.find((item) => item.id === worksheet.dispatch_card_id);
  if (!assignedDispatch) return res.status(404).json({ success: false, message: "Dispatch card not found." });
  if (!requireAssignedDispatch(actor, assignedDispatch, req.db, res)) return;
  
  // Chat B: an independent ORAC Supervisor reviews only after the client
  // representative has acknowledged the work. Submitted-but-not-yet-
  // acknowledged worksheets are not eligible for Supervisor review.
  if (worksheet.status !== "Client_Acknowledged") {
    return res.status(400).json({ success: false, message: `Timesheet review requires Client_Acknowledged status, not ${worksheet.status}.` });
  }

  const { decision, comment } = req.body;
  if (decision === "return" && !String(comment || "").trim()) {
    return res.status(400).json({ success: false, message: "Returning a timesheet requires a supervisor comment." });
  }

  if (decision === "approve") {
    const submissionAudit = (req.db.audit_logs || [])
      .filter((entry) => entry.entity_type === "field_worksheet" && entry.entity_id === worksheet.id && entry.action === "WORKSHEET_SUBMITTED")
      .sort((left, right) => String(right.created_at || "").localeCompare(String(left.created_at || "")))[0];
    const submittedBy = worksheet.submitted_by || submissionAudit?.actor_id;
    if (!submittedBy) {
      return res.status(409).json({
        success: false,
        message: "Timesheet approval is blocked because its submission ownership cannot be verified. Return and resubmit the worksheet."
      });
    }
    if (submittedBy === actor.id) {
      return res.status(403).json({
        success: false,
        message: "The user who submitted this timesheet cannot approve it. Assign an independent reviewer."
      });
    }

    const dispatch = req.db.dispatch_cards.find((item) => item.id === worksheet.dispatch_card_id);
    const purchaseOrder = dispatch && req.db.purchase_orders.find((item) =>
      item.id === dispatch.purchase_order_id || item.quotation_id === dispatch.quotation_id
    );
    if (purchaseOrder?.verified_by === actor.id) {
      return res.status(403).json({
        success: false,
        message: "The user who verified this purchase order cannot approve its field worksheet. Assign an independent reviewer."
      });
    }
  }

  const before = { ...worksheet };
  if (isTimesheetV2(worksheet)) {
    // Reviewer sees (and the record keeps) the server's own classification at the moment of approval.
    worksheet.server_checks = classifyTimesheet(worksheet);
    if (decision === "approve") {
      if (worksheet.server_checks.flags.some((f) => f.severity === "blocking")) {
        return res.status(409).json({ success: false, code: "BLOCKING_FLAGS", message: `This Timesheet has blocking checks: ${worksheet.server_checks.flags.filter((f) => f.severity === "blocking").map((f) => f.message).join(" ")} Return it for correction.` });
      }
      worksheet.flags_at_approval = worksheet.server_checks.flags.filter((f) => f.severity !== "info");
    }
  }
  worksheet.status = decision === "approve" ? "Supervisor_Approved" : "Returned_For_Correction";
  worksheet.supervisor_comment = comment || "";
  worksheet.approved_by = decision === "approve" ? actor.id : null;
  worksheet.approved_at = decision === "approve" ? new Date().toISOString() : null;
  worksheet.updated_at = new Date().toISOString();
  req.store.audit(req.db, actor, "field_worksheet", worksheet.id, decision === "approve" ? "WORKSHEET_APPROVED" : "WORKSHEET_RETURNED", before, worksheet);
  
  res.json({ success: true, data: worksheet });
};

export const approveAmendment = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "approveAmendment");
  
  const poId = req.params.id;
  const po = req.db.purchase_orders.find((item) => item.id === poId);
  if (!po) return res.status(404).json({ success: false, message: "Purchase order not found." });

  // GAP FIX (Chat E, separation of duties): same maker-checker rule already
  // applied to worksheet approval (see reviewWorksheet). The user who verified
  // the PO amount must not also approve an increase to that same amount.
  // Admin is not exempt: the rule is about the individual, not the role.
  if (po.verified_by && po.verified_by === actor.id) {
    return res.status(403).json({
      success: false,
      message: "The user who verified this purchase order cannot approve its amendment. Assign an independent approver."
    });
  }

  const newAmount = req.body.new_amount;
  const evidencedValue = calculatePurchaseOrderEvidenceValue(req.db, po.id);
  if (evidencedValue <= Number(po.po_amount)) {
    return res.status(409).json({
      success: false,
      message: "No recorded PO overrun requires an amendment. Record the additional work or materials first, then approve it during monthly reconciliation."
    });
  }
  if (newAmount <= po.po_amount) {
    return res.status(400).json({ success: false, message: "Amended PO amount must be greater than current PO amount." });
  }
  if (newAmount < evidencedValue) {
    return res.status(400).json({
      success: false,
      message: "Amended PO amount must cover the recorded work and materials before invoice readiness can be restored."
    });
  }

  const amendment = {
    id: req.store.id("amend"),
    purchase_order_id: poId,
    reason: String(req.body.reason || "Timesheet/material variance").trim(),
    previous_amount: po.po_amount,
    new_amount: newAmount,
    approved_by: actor.id,
    approved_at: new Date().toISOString()
  };
  
  req.db.po_amendments.push(amendment);
  const before = { ...po };
  po.po_amount = newAmount;
  po.requires_amendment = false;
  req.store.recalculateVariance(req.db, po.id);
  req.store.audit(req.db, actor, "po_amendment", amendment.id, "PO_AMENDMENT_APPROVED", before, { po, amendment });
  
  res.json({ success: true, data: amendment });
};
