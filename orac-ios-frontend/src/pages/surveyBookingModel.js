// Pure helpers for the survey booking form: Client -> Site -> Equipment.
// No React, no network. The server stays the authority (see surveyController.js).

export const EMPTY_OPTIONS = { clients: [], sites: [], equipment: [] };

export function normaliseOptions(response) {
  const body = response?.data ?? response ?? {};
  const list = (value) => (Array.isArray(value) ? value : []);
  return { clients: list(body.clients), sites: list(body.sites), equipment: list(body.equipment) };
}

export function clientChoices(options) {
  return options.clients.map((c) => ({ value: c.id, label: c.name }));
}

export function siteChoices(options, clientId) {
  if (!clientId) return [];
  return options.sites.filter((s) => s.client_id === clientId).map((s) => ({ value: s.id, label: s.name }));
}

export function equipmentChoices(options, siteId) {
  if (!siteId) return [];
  return options.equipment
    .filter((e) => e.site_id === siteId)
    .map((e) => ({ value: e.id, label: e.name || e.tag_code, hint: [e.tag_code, e.area].filter(Boolean).join(" · ") }));
}

export function selectClient(form, options, clientId) {
  if (clientId === form.client_id) return form;
  const client = options.clients.find((c) => c.id === clientId);
  // A new parent clears every dependent choice so a stale child can never be submitted.
  return { ...form, client_id: clientId, client_name: client?.name || "", mine_site_id: "", mine_site: "", equipment_tag_id: "", equipment_tag_name: "" };
}

export function selectSite(form, options, siteId) {
  if (siteId === form.mine_site_id) return form;
  const site = options.sites.find((s) => s.id === siteId);
  return { ...form, mine_site_id: siteId, mine_site: site?.name || "", equipment_tag_id: "", equipment_tag_name: "" };
}

export function selectEquipment(form, options, equipmentId) {
  const item = options.equipment.find((e) => e.id === equipmentId);
  return { ...form, equipment_tag_id: equipmentId, equipment_tag_name: item?.name || item?.tag_code || "" };
}

// After a reload, drop any selection the server no longer offers and say which.
export function reconcileSelection(form, options) {
  const cleared = [];
  let next = form;
  if (next.client_id && !options.clients.some((c) => c.id === next.client_id)) {
    cleared.push("client");
    next = selectClient(next, options, "");
  }
  if (next.mine_site_id && !options.sites.some((s) => s.id === next.mine_site_id && s.client_id === next.client_id)) {
    cleared.push("site");
    next = selectSite(next, options, "");
  }
  if (next.equipment_tag_id && !options.equipment.some((e) => e.id === next.equipment_tag_id && e.site_id === next.mine_site_id)) {
    cleared.push("equipment");
    next = selectEquipment(next, options, "");
  }
  return { form: next, cleared };
}

// Why a dependent list is empty, in words (never an unexplained blank).
export function emptyMessage(options, form, level) {
  if (level === "client") return options.clients.length ? "" : "No active clients are available to you. Ask an Administrator if this looks wrong.";
  if (level === "site") {
    if (!form.client_id) return "Choose a client first.";
    return siteChoices(options, form.client_id).length ? "" : "This client has no active sites. Ask an Administrator to add one.";
  }
  if (!form.mine_site_id) return "Choose a site first.";
  return equipmentChoices(options, form.mine_site_id).length ? "" : "This site has no active equipment. Ask an Administrator to add it.";
}

export const FIELD_IDS = {
  client_id: "survey-client",
  mine_site_id: "survey-site",
  equipment_tag_id: "survey-equipment",
  scheduled_at: "survey-scheduled-at",
  client_engineer_name: "survey-engineer-name"
};

// Legacy dates without an offset were booked in Zimbabwe time.
export function surveyStartMs(value) {
  if (typeof value !== "string") return NaN;
  const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value);
  return Date.parse(localTime ? value + "+02:00" : value);
}

export function nextScheduledSurvey(records, now = Date.now()) {
  let next = null;
  let earliestStart = Infinity;
  for (const survey of records) {
    if (survey.status !== "SCHEDULED") continue;
    const start = surveyStartMs(survey.scheduled_at);
    const duration = Number(survey.duration_minutes) || 60;
    if (!Number.isFinite(start) || start >= earliestStart || start + duration * 60_000 <= now) continue;
    next = survey;
    earliestStart = start;
  }
  return next;
}

// Match the room endpoint's expiry window for display. The server decides access.
export function canRequestSurveyRoom(survey, now = Date.now()) {
  if (!survey || survey.meeting_is_mock || (survey.status && survey.status !== "SCHEDULED")) return false;
  const expiry = surveyStartMs(survey.scheduled_at) + (Number(survey.duration_minutes) + 30) * 60_000;
  return !Number.isFinite(expiry) || expiry > now;
}


export function validateBooking(form, now = Date.now()) {
  const errors = [];
  if (!form.client_id) errors.push({ field: "client_id", message: "Choose a client." });
  if (!form.mine_site_id) errors.push({ field: "mine_site_id", message: "Choose a site for this client." });
  if (!form.equipment_tag_id) errors.push({ field: "equipment_tag_id", message: "Choose the equipment to be surveyed." });
  if (!form.scheduled_at) {
    errors.push({ field: "scheduled_at", message: "Enter a date and time in Zimbabwe time." });
  } else {
    const ms = surveyStartMs(form.scheduled_at);
    if (!Number.isFinite(ms)) errors.push({ field: "scheduled_at", message: "Enter a valid date and time." });
    else if (ms <= now) errors.push({ field: "scheduled_at", message: "Choose a time in the future (Zimbabwe time)." });
  }
  if (!String(form.client_engineer_name || "").trim()) errors.push({ field: "client_engineer_name", message: "Enter the client engineer's name." });
  return errors;
}

export function toPayload(form) {
  const { client_id, client_name, mine_site_id, mine_site, equipment_tag_id, equipment_tag_name, scheduled_at, duration_minutes, host_specialist_id, host_specialist_name, client_engineer_name, client_engineer_email } = form;
  const payload = { client_id, client_name, mine_site_id, mine_site, equipment_tag_id, equipment_tag_name, scheduled_at, duration_minutes, host_specialist_id, host_specialist_name, client_engineer_name: client_engineer_name.trim() };
  if (String(client_engineer_email || "").trim()) payload.client_engineer_email = client_engineer_email.trim();
  return payload;
}
