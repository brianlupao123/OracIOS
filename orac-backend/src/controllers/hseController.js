import { z } from "zod";
import {
  PreDispatchPpeChecklistSchema,
  CreateToolboxTalkSchema,
  CreateIncidentReportSchema,
  CreateCorrectiveActionSchema,
  RecordCorrectiveActionProgressSchema
} from "../schemas.js";

const CORRECTIVE_ACTION_ELEVATED_ROLES = ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"];
const ACTION_ROLES = [...CORRECTIVE_ACTION_ELEVATED_ROLES, "Technician"];
const canReceiveAction = (user) => user.is_active === true && ACTION_ROLES.includes(user.role);
const assignmentSchema = CreateCorrectiveActionSchema.extend({
  due_date: z.iso.date("Enter a valid due date."),
  action_required: z.string().trim().min(1, "Describe the work required.").max(2000)
}).strict();
const progressSchema = RecordCorrectiveActionProgressSchema.extend({
  note: z.string().trim().min(1, "Enter a progress note.").max(2000),
  evidence_reference: z.string().trim().max(250).optional()
}).strict();

function resolveActor(req) {
  if (!req.user?.id) return null;
  return (req.db?.users || []).find((user) => user.id === req.user.id && user.is_active !== false) || null;
}

function checkPermission(actor, allowedRoles = ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"]) {
  if (!actor) {
    const err = new Error("Unauthorized. Authentication required.");
    err.statusCode = 401;
    throw err;
  }
  if (!allowedRoles.includes(actor.role)) {
    const err = new Error(`Forbidden: role '${actor?.role}' lacks permission`);
    err.statusCode = 403;
    throw err;
  }
}

// ── S-11 Sensitive Control: Pre-Dispatch PPE Gate ────────────────────────────

export const recordPreDispatchPpe = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"]);

    const parseResult = PreDispatchPpeChecklistSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid PPE checklist data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    req.db.pre_dispatch_ppe_checklists = req.db.pre_dispatch_ppe_checklists || [];

    // Verify all 8 mandatory checks pass
    const allPassed = Boolean(
      val.hard_hat_pass &&
      val.metatarsal_boots_pass &&
      val.heavy_chemical_gloves_pass &&
      val.safety_glasses_pass &&
      val.high_vis_vest_pass &&
      val.respirator_mask_pass &&
      val.ear_protection_pass &&
      val.fall_arrest_harness_pass
    );

    const checklistId = req.store.id("ppe");
    const checklistNumber = `PPE-${Date.now().toString().slice(-6)}`;

    const checklist = {
      id: checklistId,
      checklist_number: checklistNumber,
      dispatch_card_id: val.dispatch_card_id,
      technician_id: val.technician_id,
      technician_name: val.technician_name,
      supervisor_id: actor.id,
      supervisor_name: actor.name,
      site_location: val.site_location,
      hard_hat_pass: val.hard_hat_pass,
      metatarsal_boots_pass: val.metatarsal_boots_pass,
      heavy_chemical_gloves_pass: val.heavy_chemical_gloves_pass,
      safety_glasses_pass: val.safety_glasses_pass,
      high_vis_vest_pass: val.high_vis_vest_pass,
      respirator_mask_pass: val.respirator_mask_pass,
      ear_protection_pass: val.ear_protection_pass,
      fall_arrest_harness_pass: val.fall_arrest_harness_pass,
      all_items_passed: allPassed,
      status: allPassed ? "PASSED" : "FAILED_BLOCKED",
      inspected_at: new Date().toISOString()
    };

    req.db.pre_dispatch_ppe_checklists.push(checklist);
    req.store.audit(req.db, actor, "pre_dispatch_ppe", checklist.id, allPassed ? "PPE_PASSED" : "PPE_FAILED_BLOCKED", null, checklist);

    if (!allPassed) {
      // A failed inspection is a recorded result, even though the gate refuses it.
      req.persistOnFailure = true;
      return res.status(400).json({
        success: false,
        code: "PPE_INSPECTION_FAILED",
        message: "The PPE inspection failed. Resolve all failed items with the supervisor before field work.",
        data: checklist
      });
    }

    return res.status(201).json({ success: true, data: checklist });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const listPpeChecklists = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Technician", "HSE & Quality"]);
    const checks = req.db.pre_dispatch_ppe_checklists || [];
    const data = actor.role === "Technician" ? checks.filter((check) => check.technician_id === actor.id) : checks;
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// ── Daily Toolbox Talks ─────────────────────────────────────────────────────

export const createToolboxTalk = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"]);

    const parseResult = CreateToolboxTalkSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid toolbox talk data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    req.db.toolbox_talks = req.db.toolbox_talks || [];

    const talkId = req.store.id("tbt");
    const talkNumber = `TBT-${Date.now().toString().slice(-6)}`;

    const talk = {
      id: talkId,
      talk_number: talkNumber,
      talk_date: val.talk_date,
      topic: val.topic,
      supervisor_id: actor.id,
      supervisor_name: actor.name,
      site_location: val.site_location,
      attendees: val.attendees,
      hazards_identified: val.hazards_identified,
      control_measures: val.control_measures,
      created_at: new Date().toISOString()
    };

    req.db.toolbox_talks.push(talk);
    req.store.audit(req.db, actor, "toolbox_talk", talk.id, "TOOLBOX_TALK_LOGGED", null, talk);

    return res.status(201).json({ success: true, data: talk });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const listToolboxTalks = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Technician", "HSE & Quality"]);
    const talks = req.db.toolbox_talks || [];
    const data = actor.role === "Technician"
      ? talks.map((talk) => ({ ...talk, attendees: talk.attendees.filter((person) => person.technician_id === actor.id) }))
        .filter((talk) => talk.attendees.length)
      : talks;
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// ── HSE Incident & Near-Miss Reporting ───────────────────────────────────────

export const reportIncident = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Technician", "HSE & Quality"]);

    const parseResult = CreateIncidentReportSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid incident data",
        errors: parseResult.error.issues
      });
    }

    const val = parseResult.data;
    req.db.hse_incident_reports = req.db.hse_incident_reports || [];

    const incidentId = req.store.id("inc");
    const incidentNumber = `INC-${Date.now().toString().slice(-6)}`;

    const incident = {
      id: incidentId,
      incident_number: incidentNumber,
      incident_date: val.incident_date,
      site_location: val.site_location,
      severity: val.severity,
      description: val.description,
      immediate_action_taken: val.immediate_action_taken,
      root_cause: val.root_cause || null,
      corrective_preventative_action: val.corrective_preventative_action || null,
      reported_by: actor.id,
      reported_by_name: actor.name,
      status: "OPEN",
      created_at: new Date().toISOString()
    };

    req.db.hse_incident_reports.push(incident);
    req.store.audit(req.db, actor, "hse_incident", incident.id, "INCIDENT_REPORTED", null, incident);

    return res.status(201).json({ success: true, data: incident });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const listIncidents = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "Technician", "HSE & Quality"]);
    const reports = req.db.hse_incident_reports || [];
    const incidents = actor.role === "Technician" ? reports.filter((i) => i.reported_by === actor.id) : reports;
    return res.json({ success: true, data: incidents });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const getHseSummary = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"]);

    const ppeList = req.db.pre_dispatch_ppe_checklists || [];
    const talks = req.db.toolbox_talks || [];
    const incidents = req.db.hse_incident_reports || [];

    const summary = {
      total_ppe_inspections: ppeList.length,
      passed_ppe_inspections: ppeList.filter((p) => p.status === "PASSED").length,
      blocked_ppe_inspections: ppeList.filter((p) => p.status === "FAILED_BLOCKED").length,
      total_toolbox_talks: talks.length,
      total_incidents: incidents.length,
      open_incidents: incidents.filter((i) => i.status === "OPEN").length
    };

    return res.json({ success: true, data: summary });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// ── B8: HSE Corrective Actions ───────────────────────────────────────────────
//
// Tracks responsible person, due date, status and evidence against an
// existing incident's free-text corrective_preventative_action field. There
// is deliberately no "close"/"verify" action here: who may formally close a
// corrective action is an open HSE ownership decision (see the handoff and
// ORAC_B7_B8_B9_CLAUDE_RETURN_20261213.md). The furthest status reachable
// through this code is Completed_Pending_Verification.

export const listCorrectiveActionAssignees = (req, res) => {
  try {
    checkPermission(resolveActor(req), CORRECTIVE_ACTION_ELEVATED_ROLES);
    const data = req.db.users.filter(canReceiveAction).map(({ id, name, role }) => ({ id, name, role }));
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const createCorrectiveAction = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, CORRECTIVE_ACTION_ELEVATED_ROLES);

    const parseResult = assignmentSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid corrective action data",
        errors: parseResult.error.issues
      });
    }
    const val = parseResult.data;

    const incident = (req.db.hse_incident_reports || []).find((i) => i.id === val.incident_id);
    if (!incident) return res.status(404).json({ success: false, message: "Incident not found." });

    const responsible = (req.db.users || []).find((u) => u.id === val.responsible_person_id && canReceiveAction(u));
    if (!responsible) return res.status(400).json({ success: false, message: "Choose an active user with access to HSE." });

    req.db.hse_corrective_actions = req.db.hse_corrective_actions || [];

    const actionId = req.store.id("cact");
    const action = {
      id: actionId,
      action_number: `CACT-${actionId.replace(/^cact[_-]/i, "").toUpperCase()}`,
      incident_number: incident.incident_number || incident.id,
      incident_id: val.incident_id,
      responsible_person_id: val.responsible_person_id,
      responsible_person_name: responsible.name || responsible.id,
      due_date: val.due_date,
      action_required: val.action_required,
      status: "Open",
      evidence: [],
      assigned_by: actor.id,
      assigned_by_name: actor.name,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    req.db.hse_corrective_actions.push(action);
    req.store.audit(req.db, actor, "hse_corrective_action", action.id, "CORRECTIVE_ACTION_ASSIGNED", null, action);

    return res.status(201).json({ success: true, data: action });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const recordCorrectiveActionProgress = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ACTION_ROLES);
    const actions = req.db.hse_corrective_actions || [];
    const index = actions.findIndex((a) => a.id === req.params.id);
    const action = actions[index];
    if (!action) return res.status(404).json({ success: false, message: "Corrective action not found." });

    const isElevated = CORRECTIVE_ACTION_ELEVATED_ROLES.includes(actor.role);
    const isResponsiblePerson = action.responsible_person_id === actor.id;
    if (!isElevated && !isResponsiblePerson) {
      return res.status(403).json({ success: false, message: "Only the responsible person or an elevated HSE role may record progress on this corrective action." });
    }

    const parseResult = progressSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.issues[0]?.message || "Invalid corrective action progress data",
        errors: parseResult.error.issues
      });
    }
    const val = parseResult.data;
    const statuses = progressSchema.shape.status.options;
    if (!statuses.includes(action.status) || statuses.indexOf(val.status) < statuses.indexOf(action.status)) {
      return res.status(409).json({ success: false, message: "Progress cannot move backwards. Refresh to see the latest status." });
    }

    const now = new Date().toISOString();
    const entry = {
      id: req.store.id("cacte"),
      note: val.note,
      evidence_reference: val.evidence_reference || null,
      status_recorded: val.status,
      recorded_by: actor.id,
      recorded_by_name: actor.name,
      recorded_at: now
    };
    // The store retains object references in audit entries until serialization.
    const updated = { ...action, status: val.status, updated_at: now, evidence: [...(action.evidence || []), entry] };
    actions[index] = updated;
    req.store.audit(req.db, actor, "hse_corrective_action", action.id, "CORRECTIVE_ACTION_PROGRESS_RECORDED", action, updated);

    return res.json({ success: true, data: updated });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const listCorrectiveActions = (req, res) => {
  try {
    const actor = resolveActor(req);
    checkPermission(actor, ACTION_ROLES);
    const records = req.db.hse_corrective_actions || [];
    const actions = CORRECTIVE_ACTION_ELEVATED_ROLES.includes(actor.role)
      ? records
      : records.filter((a) => a.responsible_person_id === actor.id);
    return res.json({ success: true, data: actions });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};
