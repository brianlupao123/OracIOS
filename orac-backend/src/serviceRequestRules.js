// Client Service Requests - pure domain rules (no I/O, no Express, no store).
// Workflow: Client Viewer request -> Sales/Operations triage -> one explicit lead.

export const SERVICE_REQUEST_STATUS = Object.freeze({
  SUBMITTED: "Submitted",
  ACKNOWLEDGED: "Acknowledged",
  ACCEPTED: "Accepted",
  DECLINED: "Declined",
  CONVERTED: "Converted_To_Lead"
});

export const SERVICE_REQUEST_STATUSES = Object.freeze(Object.values(SERVICE_REQUEST_STATUS));

// Same vocabulary as the public request form (frontend LandingPage.jsx).
export const SERVICE_REQUEST_URGENCIES = Object.freeze(["standard", "planned_shutdown", "urgent_downtime"]);

export const SERVICE_REQUEST_LIMITS = Object.freeze({ title: 160, serviceNeed: 2000, note: 1000 });

// The only status changes a triage decision may make. Conversion is separate.
export const TRIAGE_DECISIONS = Object.freeze({
  acknowledge: Object.freeze({
    from: [SERVICE_REQUEST_STATUS.SUBMITTED],
    to: SERVICE_REQUEST_STATUS.ACKNOWLEDGED,
    action: "SERVICE_REQUEST_ACKNOWLEDGED"
  }),
  accept: Object.freeze({
    from: [SERVICE_REQUEST_STATUS.ACKNOWLEDGED],
    to: SERVICE_REQUEST_STATUS.ACCEPTED,
    action: "SERVICE_REQUEST_ACCEPTED"
  }),
  decline: Object.freeze({
    from: [SERVICE_REQUEST_STATUS.SUBMITTED, SERVICE_REQUEST_STATUS.ACKNOWLEDGED],
    to: SERVICE_REQUEST_STATUS.DECLINED,
    action: "SERVICE_REQUEST_DECLINED"
  })
});

export const TRIAGE_DECISION_NAMES = Object.freeze(Object.keys(TRIAGE_DECISIONS));

export function findTriageDecision(name) {
  // Own-property lookup: "constructor", "__proto__" etc. are never decisions.
  return typeof name === "string" && Object.hasOwn(TRIAGE_DECISIONS, name) ? TRIAGE_DECISIONS[name] : null;
}

const isActive = (item) => item?.is_active !== false;

function indexOwnedLocations(db, clientId) {
  const sites = new Map();
  for (const site of db.mine_sites || []) {
    if (site.client_id === clientId && isActive(site)) sites.set(site.id, site);
  }

  const plantSites = new Map();
  for (const plant of db.plants || []) {
    const site = sites.get(plant.mine_site_id);
    if (site && isActive(plant)) plantSites.set(plant.id, site);
  }

  const sectionSites = new Map();
  for (const section of db.plant_sections || []) {
    const site = plantSites.get(section.plant_id);
    if (site && isActive(section)) sectionSites.set(section.id, site);
  }

  const equipment = new Map();
  for (const tag of db.equipment_tags || []) {
    const site = sectionSites.get(tag.plant_section_id);
    if (site && isActive(tag)) equipment.set(tag.id, { tag, site });
  }

  return { sites, equipment };
}

export function serviceRequestLocations(db, clientId) {
  const { sites, equipment } = indexOwnedLocations(db, clientId);
  const options = new Map();
  for (const site of sites.values()) options.set(site.id, { id: site.id, name: site.name, equipment: [] });
  for (const { tag, site } of equipment.values()) options.get(site.id).equipment.push({ id: tag.id, tag_code: tag.tag_code });
  return [...options.values()];
}

/**
 * Resolves the optional mine site / equipment tag against the caller's own
 * client. Missing, archived and other-client records all give the same
 * answer so a caller cannot probe for another client's records.
 */
export function resolveOwnedReferences(db, clientId, { mine_site_id: mineSiteId, equipment_tag_id: equipmentTagId } = {}) {
  if (!mineSiteId && !equipmentTagId) return { ok: true, mineSite: null, equipment: null };
  const { sites, equipment } = indexOwnedLocations(db, clientId);
  const mineSite = mineSiteId ? sites.get(mineSiteId) : null;
  if (mineSiteId && !mineSite) {
    return { ok: false, message: "The selected mine site is not available for your account." };
  }

  const selection = equipmentTagId ? equipment.get(equipmentTagId) : null;
  if (equipmentTagId && (!selection || (mineSite && mineSite.id !== selection.site.id))) {
    return { ok: false, message: "The selected equipment tag is not available for your account." };
  }

  return { ok: true, mineSite, equipment: selection?.tag || null };
}

export function isRealCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const lookup = (list, id) => (id ? (list || []).find((item) => item.id === id) || null : null);

export function linkedSurvey(db, request) {
  return db.virtual_technical_surveys?.find((survey) => survey.id === request.survey_id
    && survey.service_request_id === request.id && survey.client_id === request.client_id);
}

export function surveyRequestView(db, request, staff = false) {
  if (!request.survey_requested_at) return {};
  const survey = linkedSurvey(db, request);
  return {
    survey: {
      requested_at: request.survey_requested_at,
      status: survey?.status || (request.status === "Declined" ? "DECLINED" : "PENDING"),
      id: survey?.id, survey_number: survey?.survey_number, scheduled_at: survey?.scheduled_at,
      ...(staff && survey ? { host_specialist_id: survey.host_specialist_id,
        host_specialist_name: survey.host_specialist_name, revision: survey.revision } : {})
    }
  };
}

// What a Client Viewer may see about their own request. Internal identities,
// the triage note and lead linkage are deliberately not included.
export function toClientView(record, db) {
  const mineSite = lookup(db.mine_sites, record.mine_site_id);
  const equipment = lookup(db.equipment_tags, record.equipment_tag_id);
  return {
    ...surveyRequestView(db, record),
    id: record.id,
    title: record.title,
    service_need: record.service_need,
    urgency: record.urgency,
    mine_site_id: record.mine_site_id,
    mine_site_name: mineSite && mineSite.client_id === record.client_id ? mineSite.name : null,
    equipment_tag_id: record.equipment_tag_id,
    equipment_tag_code: equipment ? equipment.tag_code : null,
    requested_date: record.requested_date,
    ...(record.requested_items?.length ? { requested_items: record.requested_items } : {}),
    ...(record.other_location ? { other_location: record.other_location } : {}),
    status: record.status,
    triaged_at: record.triaged_at,
    created_at: record.created_at,
    updated_at: record.updated_at
  };
}

// Full record plus display names (derived at read time, never stored).
export function toTriageView(record, db) {
  return {
    ...record,
    ...surveyRequestView(db, record, true),
    client_name: lookup(db.clients, record.client_id)?.name || null,
    mine_site_name: lookup(db.mine_sites, record.mine_site_id)?.name || null,
    equipment_tag_code: lookup(db.equipment_tags, record.equipment_tag_id)?.tag_code || null,
    created_by_name: lookup(db.users, record.created_by_user_id)?.name || null,
    triaged_by_name: lookup(db.users, record.triaged_by_user_id)?.name || null
  };
}

/**
 * Builds the ORAC lead for an accepted request, following the existing
 * createLead shape (coreController.js) plus traceability fields. Only data
 * ORAC already holds is used; nothing is invented.
 */
export function linkedQuoteRequest(db, quote) {
  const lead = lookup(db.leads, quote.source_lead_id);
  if (!lead || lead.client_id !== quote.client_id) return null;
  const request = lookup(db.service_requests, lead.service_request_id);
  return request?.client_id === quote.client_id ? request : null;
}

export function linkedQuoteSite(db, quote) {
  const request = linkedQuoteRequest(db, quote);
  const site = lookup(db.mine_sites, request?.mine_site_id);
  return site?.client_id === quote.client_id ? site : null;
}

export function buildLeadFromRequest(record, db, leadId, timestamp) {
  const client = lookup(db.clients, record.client_id);
  const requester = lookup(db.users, record.created_by_user_id);
  const mineSite = lookup(db.mine_sites, record.mine_site_id);
  return {
    id: leadId,
    company_name: client?.name || "",
    contact_name: String(requester?.name || client?.contact_person || "").trim(),
    email: String(requester?.email || client?.email || "").trim(),
    phone: "",
    mine_site: mineSite && mineSite.client_id === record.client_id ? String(mineSite.name || "").trim() : record.other_location || "",
    service_need: record.service_need,
    urgency: record.urgency,
    status: "New",
    created_at: timestamp,
    service_request_id: record.id,
    client_id: record.client_id,
    mine_site_id: record.mine_site_id,
    equipment_tag_id: record.equipment_tag_id,
    requested_date: record.requested_date,
    ...(record.requested_items?.length ? { requested_items: record.requested_items } : {})
  };
}
