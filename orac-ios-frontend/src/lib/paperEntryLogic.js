// Pure helpers for the Sales Desk "Paper Entry" of a signed paper Timesheet.
// No React, no fetch. The server re-validates everything; this only shapes input,
// gives early feedback, and decides which origin badge a row shows.
// There is deliberately no rate, amount or cost field anywhere in this module.
import { EMPTY_TIMESHEET_FORM, validateTimesheetForm, buildTimesheetPayload } from "./timesheetFormLogic.js";

export const ENTRY_SOURCE = Object.freeze({ SITE_DIGITAL: "site_digital", PAPER: "paper" });

const PAPER_ENTRY_SOURCE = "paper_entry";

export function canContinueOwnPaperEntry(user, timesheet) {
  return user?.role === "Sales" && Boolean(user.id) && timesheet?.created_by === user.id
    && timesheet.source === PAPER_ENTRY_SOURCE && Boolean(timesheet.paper_entry)
    && !timesheet.superseded_by && ["Draft", "Returned_For_Correction"].includes(timesheet.status);
}

// Where a Timesheet came from. Anything not recorded as paper is a direct on-site entry.
export function entrySourceOf(ws) {
  if (!ws) return ENTRY_SOURCE.SITE_DIGITAL;
  if (ws.source === PAPER_ENTRY_SOURCE || paperReferenceOf(ws) || ws.status === "Captured_From_Signed_Paper") {
    return ENTRY_SOURCE.PAPER;
  }
  const legacySource = String(ws.entry_source || ws.entry_mode || "").toLowerCase();
  if (legacySource === ENTRY_SOURCE.PAPER || legacySource === "paper_verified") return ENTRY_SOURCE.PAPER;
  return ENTRY_SOURCE.SITE_DIGITAL;
}

export const ENTRY_SOURCE_BADGE = Object.freeze({
  [ENTRY_SOURCE.SITE_DIGITAL]: { icon: "🟢", label: "Site Digital Entry", tone: "green", hint: "Entered directly by the Supervisor on site." },
  [ENTRY_SOURCE.PAPER]: { icon: "🔵", label: "Paper Verified Entry", tone: "blue", hint: "Entered from a signed paper booklet." }
});

export function paperReferenceOf(ws) {
  return String(ws?.paper_entry?.client_paper_reference || ws?.client_paper_reference || ws?.paper_reference || ws?.paper_ref || "").trim();
}

export const EMPTY_PAPER_FORM = () => ({
  ...EMPTY_TIMESHEET_FORM(),
  technician_id: "",
  paper_reference: "",
  client_signatory: ""
});

// Technician choices from a users list, recorded Timesheets, and/or active technician profiles. De-duplicated by id.
export function technicianOptions(users = [], worksheets = [], profiles = []) {
  const map = new Map();
  for (const p of profiles || []) {
    if (!p) continue;
    const id = p.id || p.technician_id;
    if (!id) continue;
    map.set(id, {
      id,
      name: p.name || p.full_name || id,
      trade: p.trade || p.technician_trade || "",
      national_id: p.national_id || "",
      staff_id: p.staff_id || "",
      worker_type: p.worker_type || "permanent"
    });
  }
  for (const u of users || []) {
    if (!u || u.role !== "Technician" || u.active === false || u.is_active === false || u.status === "Inactive") continue;
    if (map.has(u.id)) {
      const existing = map.get(u.id);
      if (!existing.trade && (u.trade || u.technician_trade)) existing.trade = u.trade || u.technician_trade;
      if (!existing.national_id && u.national_id) existing.national_id = u.national_id;
      if (!existing.worker_type && u.worker_type) existing.worker_type = u.worker_type;
      continue;
    }
    map.set(u.id, {
      id: u.id,
      name: u.name || u.full_name || u.email || u.id,
      trade: u.trade || u.technician_trade || "",
      national_id: u.national_id || "",
      worker_type: u.worker_type || "permanent"
    });
  }
  for (const w of worksheets || []) {
    if (!w?.technician_id || map.has(w.technician_id)) continue;
    map.set(w.technician_id, {
      id: w.technician_id,
      name: w.technician_name || w.worker_name || w.technician_id,
      trade: w.technician_trade || "",
      national_id: w.technician_national_id || "",
      worker_type: w.worker_type || "permanent"
    });
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// The technician is the worker; the paper carries their signature, so the on-screen
// declaration is never used for a paper entry.
function effective(form, tech) {
  return {
    ...form,
    worker_type: "technician",
    worker_name: tech?.name || "",
    worker_category: form.worker_category || tech?.trade || "",
    technician_trade: "",
    national_id: "",
    employee_name: form.signed_copy_image ? tech?.name || "" : "",
    employee_attest: false
  };
}

export function validatePaperEntry(form, tech, { submit = false, role = "Sales" } = {}) {
  const errors = [];
  if (!form.technician_id || !tech) errors.push("Choose the technician who worked these hours.");
  if (!String(form.paper_reference || "").trim()) errors.push("Enter the Physical Booklet / Sheet Ref # (for example Booklet #42 - Sheet 15).");
  if (!String(form.client_signatory || "").trim()) errors.push("Enter the client representative who signed the paper.");
  if (submit && !form.signed_copy_image) errors.push("Attach the scanned copy or a photo of the signed sheet.");
  const base = validateTimesheetForm(effective(form, tech), { submit, role })
    .filter((e) => !e.startsWith("Worker sign-off")); // paper wording is handled above
  return [...errors, ...base];
}

// paperFileId: the signed copy already stored by paperFiles.upload. It replaces the picture in the form.
export function buildPaperPayload(form, tech, { submit = false, role = "Sales", paperFileId = "" } = {}) {
  const body = buildTimesheetPayload(effective(form, tech), { submit, role });
  if (paperFileId) { delete body.signed_copy_image; body.paper_file_id = paperFileId; }
  body.source = PAPER_ENTRY_SOURCE;
  body.technician_id = tech.id;
  body.client_paper_reference = String(form.paper_reference).trim();
  body.signatory_name_on_paper = String(form.client_signatory).trim();
  return body;
}
