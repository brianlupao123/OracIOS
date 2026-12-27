import { encryptPaymentDetails, decryptPaymentDetails, paymentFieldsIn, paymentEncryptionConfigured } from "../paymentDetails.js";
import { APPROVED_EMPLOYEE_ROLES, requirePermission, roles } from "../permissions.js";
import { createClientRecord, createCatalogItemRecord, MasterDataRuleError } from "../services/masterDataService.js";
import { AssignCommercialOwnershipSchema } from "../schemas.js";
import bcrypt from "bcrypt";
import { toAdminManagedUser, toPublicUser } from "../accountTokens.js";
import { assignStaffId, isStaffIdEligible, findDuplicateWorkerRefs, previewStaffNumbering } from "../workerRef.js";
import { revokeSessions } from "../middleware/auth.js";
import {
  validateParentAssignment,
  validateTagCodeUnique,
  normaliseTagCode,
  mineSiteIdForPlantSection,
  enrichClient,
  enrichMineSite,
  enrichPlant,
  enrichPlantSection,
  enrichEquipmentTag
} from "../services/entityHierarchy.js";
import { hasPermission } from "../permissions.js";

function getActor(req) {
  return req.db.users.find((u) => u.id === req.user.id);
}

const safeUser = toPublicUser;

// GAP FIX (Chat E): a Client Viewer with no client_id, or a client_id that
// does not match any real client, is not a security problem (clientScope.js
// already fails closed — such a user sees nothing) but it is a silently
// broken account: nobody would know until that person logs in and finds an
// empty portal. This checks the *final* role/client_id state a write would
// produce and rejects it up front instead. It never widens access — it only
// narrows which writes succeed.
function clientLinkProblem(db, role, clientId) {
  if (role !== roles.CLIENT_VIEWER) return null;
  if (!clientId) return "client_id is required when role is Client Viewer.";
  const client = (db.clients || []).find((c) => c.id === clientId);
  if (!client) return "client_id does not match an existing client.";
  return null;
}


// Contractor payment details: written only by Admin (manageUsers), encrypted at rest, never echoed back.
// Returns { error } or { envelope, fields } so a rejected request leaves nothing half-saved.
function preparePaymentDetails(target, body, finalRole) {
  const fields = paymentFieldsIn(body);
  if (!fields.length) return { envelope: undefined, fields };
  if (finalRole !== "Technician") return { error: "Payment details can only be saved for Technician records." };
  if (!paymentEncryptionConfigured()) return { error: "Payment details cannot be saved yet: ORAC_PAYMENT_ENCRYPTION_KEY is not configured on the server.", status: 503 };
  const current = target?.payment_details ? decryptPaymentDetails(target.payment_details) : {};
  const merged = { ...current };
  for (const f of fields) merged[f] = body[f];
  return { envelope: encryptPaymentDetails(merged), fields };
}

// Older Admin portal bundles sent the encrypted EcoCash contact under `phone_number`.
// Normalize that alias at the API boundary; an empty legacy control is not an explicit clear.
function normalizeAdminPaymentInput(body) {
  const { phone_number, ...rest } = body || {};
  if (rest.ecocash_number === undefined && typeof phone_number === "string" && phone_number.trim()) {
    rest.ecocash_number = phone_number.trim();
  }
  return rest;
}

// ── Users (Admin-only: role changes are gated entirely by manageUsers) ──
const normalizedEmail = (email) => String(email || "").trim().toLowerCase();

function userEmailConflict(db, email, excludedUserId) {
  const key = normalizedEmail(email);
  return db.users.some((user) => user.id !== excludedUserId && normalizedEmail(user.email) === key);
}

// One Pastel employee code belongs to one person. Two people sharing a code would be paid as one.
const codeKey = (code) => String(code || "").trim().toUpperCase();

function employeeCodeConflict(db, code, excludedUserId) {
  const key = codeKey(code);
  return key ? db.users.find((user) => user.id !== excludedUserId && APPROVED_EMPLOYEE_ROLES.includes(user.role) && codeKey(user.employee_code) === key) : null;
}

function rejectSharedEmployeeCode(res, owner) {
  return res.status(409).json({
    success: false, code: "EMPLOYEE_CODE_IN_USE",
    message: `This employee code already belongs to ${owner.name}. Nothing was saved. Check the code in Pastel Payroll.`
  });
}

function rejectDuplicateEmail(res) {
  return res.status(409).json({ success: false, message: "An account with this email already exists." });
}

export const createUser = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageUsers");
  const body = req.body;
  if (userEmailConflict(req.db, body.email)) return rejectDuplicateEmail(res);
  const codeOwner = APPROVED_EMPLOYEE_ROLES.includes(body.role) ? employeeCodeConflict(req.db, body.employee_code) : null;
  if (codeOwner) return rejectSharedEmployeeCode(res, codeOwner);
  const linkProblem = clientLinkProblem(req.db, body.role, body.client_id || null);
  if (linkProblem) return res.status(400).json({ success: false, message: linkProblem });
  const pay = preparePaymentDetails(null, normalizeAdminPaymentInput(body), body.role);
  if (pay.error) return res.status(pay.status || 400).json({ success: false, message: pay.error });
  const user = {
    id: req.store.id("u"),
    name: body.name,
    email: body.email,
    role: body.role,
    is_active: body.is_active !== undefined ? body.is_active : true,
    client_id: body.client_id || null,
    trade: body.role === "Technician" ? (body.trade || null) : null,
    national_id: body.role === "Technician" ? (body.national_id || null) : null,
    employee_code: APPROVED_EMPLOYEE_ROLES.includes(body.role) ? (body.employee_code || null) : null,
    password_hash: bcrypt.hashSync(body.password, 10),
    password_changed_by: actor.id,
    created_at: new Date().toISOString()
  };
  if (pay.envelope) user.payment_details = { ...pay.envelope, updated_by: actor.id, updated_at: new Date().toISOString() };
  assignStaffId(req.db, user); // every approved employee role gets a stable Staff ID; Client Viewer (portal) never does
  req.db.users.push(user);
  req.store.audit(req.db, actor, "user", user.id, "ADMIN_USER_CREATED", null, safeUser(user));
  if (pay.fields.length) req.store.audit(req.db, actor, "user", user.id, "ADMIN_USER_PAYMENT_DETAILS_CHANGED", null, { fields_changed: pay.fields });
  res.json({ success: true, data: toAdminManagedUser(user) });
};

export const updateUser = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageUsers");
  const target = req.db.users.find((u) => u.id === req.params.id);
  if (!target) return res.status(404).json({ success: false, message: "User not found." });
  if (req.body.email !== undefined && normalizedEmail(req.body.email) !== normalizedEmail(target.email) &&
      userEmailConflict(req.db, req.body.email, target.id)) {
    return rejectDuplicateEmail(res);
  }
  // Validate the FINAL state (existing fields + this request's changes)
  // before mutating anything, the same discipline contractsController.js
  // uses: a rejected request must leave no partial change.
  const finalRole = req.body.role !== undefined ? req.body.role : target.role;
  const finalClientId = req.body.client_id !== undefined ? req.body.client_id : target.client_id;
  const finalIsActive = req.body.is_active !== undefined ? req.body.is_active : target.is_active;
  // Checked when the code changes or the person joins an employee role, so an older shared code never blocks an
  // unrelated edit such as a new phone number.
  const finalCode = req.body.employee_code !== undefined ? req.body.employee_code : target.employee_code;
  const codeChanges = codeKey(finalCode) !== codeKey(target.employee_code) || !APPROVED_EMPLOYEE_ROLES.includes(target.role);
  const codeOwner = APPROVED_EMPLOYEE_ROLES.includes(finalRole) && codeChanges ? employeeCodeConflict(req.db, finalCode, target.id) : null;
  if (codeOwner) return rejectSharedEmployeeCode(res, codeOwner);

  // Last active Admin safeguard: prevent lockout by demoting or deactivating the last active Admin
  if (target.role === roles.ADMIN && target.is_active !== false) {
    if (finalRole !== roles.ADMIN || finalIsActive === false) {
      const activeAdmins = (req.db.users || []).filter((u) => u.role === roles.ADMIN && u.is_active !== false);
      if (activeAdmins.length <= 1) {
        return res.status(409).json({ success: false, message: "Cannot demote or deactivate the last active Admin." });
      }
    }
  }
  const linkProblem = clientLinkProblem(req.db, finalRole, finalClientId || null);
  if (linkProblem) return res.status(400).json({ success: false, message: linkProblem });
  const pay = preparePaymentDetails(target, normalizeAdminPaymentInput(req.body), finalRole);
  if (pay.error) return res.status(pay.status || 400).json({ success: false, message: pay.error });
  const before = safeUser(target);
  const priorSecurityState = [target.email, target.role, target.is_active, target.client_id];
  ["name", "email", "role", "is_active", "client_id", "trade", "national_id"].forEach((k) => {
    if (req.body[k] !== undefined) target[k] = req.body[k];
  });
  if (APPROVED_EMPLOYEE_ROLES.includes(finalRole) && req.body.employee_code !== undefined) {
    target.employee_code = req.body.employee_code;
  }
  // A user promoted into a staff-eligible role needs the same stable reference as one created
  // directly in that role. Existing references are never reassigned (see assignStaffId).
  if (isStaffIdEligible(target)) assignStaffId(req.db, target);
  // The payroll code and Staff ID follow the person through staff role changes.
  // Trade, national ID and payment details are cleared on exit from the Technician role.
  if (target.role !== "Technician") { target.trade = null; target.national_id = null; delete target.payment_details; }
  if (pay.envelope) target.payment_details = { ...pay.envelope, updated_by: actor.id, updated_at: new Date().toISOString() };
  if (req.body.password !== undefined) {
    target.password_hash = bcrypt.hashSync(req.body.password, 10);
    // Ends every session issued before this moment (checked in middleware/auth.js).
    target.password_changed_at = new Date().toISOString();
    target.password_changed_by = actor.id;
  }
  if (req.body.password !== undefined ||
      priorSecurityState.some((value, index) => value !== [target.email, target.role, target.is_active, target.client_id][index])) {
    revokeSessions(target);
    if (target.totp?.challenge) target.totp.challenge = null;
  }
  req.store.audit(req.db, actor, "user", target.id, "ADMIN_USER_UPDATED", before, safeUser(target));
  if (pay.fields.length) req.store.audit(req.db, actor, "user", target.id, "ADMIN_USER_PAYMENT_DETAILS_CHANGED", null, { fields_changed: pay.fields });
  res.json({ success: true, data: toAdminManagedUser(target) });
};

// Read-only: reports any worker_ref shared by more than one user (e.g. data that predates this
// uniqueness guarantee). Admin-only, same permission as the rest of user administration — this
// is staff-record data, not a public report. Never mutates anything.
export const getStaffIdDuplicates = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageUsers");
  res.json({ success: true, data: findDuplicateWorkerRefs(req.db) });
};

// Read-only preview of the six-digit Staff ID numbering for existing staff (see previewStaffNumbering).
// Admin-only. A GET, so persistenceMiddleware never writes: no number is reserved and no card changes.
export const getStaffIdNumberingPreview = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageUsers");
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: previewStaffNumbering(req.db) });
};

// ── Clients (top of the master-data hierarchy; no parent of their own) ──
export const createClient = (req, res) => {
  const actor = getActor(req);
  try {
    // The Register Client form may choose the main salesperson in the same step (empty = choose later).
    const client = createClientRecord({
      db: req.db, store: req.store, actor, input: req.body,
      salesOwnerId: req.body.primary_sales_owner_id || ""
    });
    res.json({ success: true, data: enrichClient(req.db, client) });
  } catch (error) {
    if (error instanceof MasterDataRuleError) {
      return res.status(400).json({ success: false, message: error.message });
    }
    throw error;
  }
};

export const updateClient = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageClients");
  const item = req.db.clients.find((c) => c.id === req.params.id);
  if (!item) return res.status(404).json({ success: false, message: "Client not found." });
  const before = { ...item };
  ["name", "client_type", "contact_person", "email"].forEach((k) => {
    if (req.body[k] !== undefined) item[k] = req.body[k];
  });
  req.store.audit(req.db, actor, "client", item.id, "ADMIN_CLIENT_UPDATED", before, item);
  res.json({ success: true, data: enrichClient(req.db, item) });
};

// ── Mine Sites (parent: Client) ──
export const createMineSite = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const body = req.body;

  const parentCheck = validateParentAssignment(req.db, { collection: "mine_sites", parentId: body.client_id });
  if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });

  const mineSite = { id: req.store.id("ms"), client_id: body.client_id, name: body.name, location: body.location || "", is_active: true };
  req.db.mine_sites.push(mineSite);
  req.store.audit(req.db, actor, "mine_site", mineSite.id, "ADMIN_MINE_SITE_CREATED", null, mineSite);
  res.json({ success: true, data: enrichMineSite(req.db, mineSite) });
};

export const updateMineSite = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const item = req.db.mine_sites.find((m) => m.id === req.params.id);
  if (!item) return res.status(404).json({ success: false, message: "Mine site not found." });

  if (req.body.client_id !== undefined) {
    const parentCheck = validateParentAssignment(req.db, {
      collection: "mine_sites",
      parentId: req.body.client_id,
      previousParentId: item.client_id
    });
    if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });
  }

  const before = { ...item };
  ["client_id", "name", "location"].forEach((k) => {
    if (req.body[k] !== undefined) item[k] = req.body[k];
  });
  req.store.audit(req.db, actor, "mine_site", item.id, "ADMIN_MINE_SITE_UPDATED", before, item);
  res.json({ success: true, data: enrichMineSite(req.db, item) });
};

// ── Plants (parent: Mine Site) ──
export const createPlant = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const body = req.body;

  const parentCheck = validateParentAssignment(req.db, { collection: "plants", parentId: body.mine_site_id });
  if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });

  const plant = { id: req.store.id("pl"), mine_site_id: body.mine_site_id, name: body.name, plant_code: body.plant_code, is_active: true };
  req.db.plants.push(plant);
  req.store.audit(req.db, actor, "plant", plant.id, "ADMIN_PLANT_CREATED", null, plant);
  res.json({ success: true, data: enrichPlant(req.db, plant) });
};

export const updatePlant = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const item = req.db.plants.find((p) => p.id === req.params.id);
  if (!item) return res.status(404).json({ success: false, message: "Plant not found." });

  if (req.body.mine_site_id !== undefined) {
    const parentCheck = validateParentAssignment(req.db, {
      collection: "plants",
      parentId: req.body.mine_site_id,
      previousParentId: item.mine_site_id
    });
    if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });
  }

  const before = { ...item };
  ["mine_site_id", "name", "plant_code"].forEach((k) => {
    if (req.body[k] !== undefined) item[k] = req.body[k];
  });
  req.store.audit(req.db, actor, "plant", item.id, "ADMIN_PLANT_UPDATED", before, item);
  res.json({ success: true, data: enrichPlant(req.db, item) });
};

// ── Plant Sections (parent: Plant) ──
export const createPlantSection = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const body = req.body;

  const parentCheck = validateParentAssignment(req.db, { collection: "plant_sections", parentId: body.plant_id });
  if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });

  const section = { id: req.store.id("ps"), plant_id: body.plant_id, name: body.name, section_code: body.section_code, is_active: true };
  req.db.plant_sections.push(section);
  req.store.audit(req.db, actor, "plant_section", section.id, "ADMIN_PLANT_SECTION_CREATED", null, section);
  res.json({ success: true, data: enrichPlantSection(req.db, section) });
};

export const updatePlantSection = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const item = req.db.plant_sections.find((s) => s.id === req.params.id);
  if (!item) return res.status(404).json({ success: false, message: "Plant section not found." });

  if (req.body.plant_id !== undefined) {
    const parentCheck = validateParentAssignment(req.db, {
      collection: "plant_sections",
      parentId: req.body.plant_id,
      previousParentId: item.plant_id
    });
    if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });
  }

  const before = { ...item };
  ["plant_id", "name", "section_code"].forEach((k) => {
    if (req.body[k] !== undefined) item[k] = req.body[k];
  });
  req.store.audit(req.db, actor, "plant_section", item.id, "ADMIN_PLANT_SECTION_UPDATED", before, item);
  res.json({ success: true, data: enrichPlantSection(req.db, item) });
};

// ── Equipment Tags (parent: Plant Section) ──
export const createEquipmentTag = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const body = req.body;

  const parentCheck = validateParentAssignment(req.db, { collection: "equipment_tags", parentId: body.plant_section_id });
  if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });

  // Tag codes are unique per mine site (ignoring case and extra spaces).
  const uniqueCheck = validateTagCodeUnique(req.db, { tagCode: body.tag_code, plantSectionId: body.plant_section_id });
  if (!uniqueCheck.ok) return res.status(uniqueCheck.status).json({ success: false, message: uniqueCheck.message });

  const equipment = {
    id: req.store.id("eq"),
    plant_section_id: body.plant_section_id,
    tag_code: body.tag_code,
    equipment_name: body.equipment_name,
    criticality: body.criticality || "medium",
    status: body.status || "active",
    is_active: true
  };
  req.db.equipment_tags.push(equipment);
  req.store.audit(req.db, actor, "equipment_tag", equipment.id, "ADMIN_EQUIPMENT_TAG_CREATED", null, equipment);
  res.json({ success: true, data: enrichEquipmentTag(req.db, equipment) });
};

export const updateEquipmentTag = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageAssets");
  const item = req.db.equipment_tags.find((e) => e.id === req.params.id);
  if (!item) return res.status(404).json({ success: false, message: "Equipment tag not found." });

  if (req.body.plant_section_id !== undefined) {
    const parentCheck = validateParentAssignment(req.db, {
      collection: "equipment_tags",
      parentId: req.body.plant_section_id,
      previousParentId: item.plant_section_id
    });
    if (!parentCheck.ok) return res.status(parentCheck.status).json({ success: false, message: parentCheck.message });
  }

  // Uniqueness is re-checked only when the code really changes, or when a
  // move puts the tag under a different mine site. Saving a legacy
  // duplicate without touching either is never blocked.
  const nextSectionId = req.body.plant_section_id !== undefined ? req.body.plant_section_id : item.plant_section_id;
  const codeChanged =
    req.body.tag_code !== undefined && normaliseTagCode(req.body.tag_code) !== normaliseTagCode(item.tag_code);
  const mineSiteChanged =
    nextSectionId !== item.plant_section_id &&
    mineSiteIdForPlantSection(req.db, nextSectionId) !== mineSiteIdForPlantSection(req.db, item.plant_section_id);
  if (codeChanged || mineSiteChanged) {
    const uniqueCheck = validateTagCodeUnique(req.db, {
      tagCode: req.body.tag_code !== undefined ? req.body.tag_code : item.tag_code,
      plantSectionId: nextSectionId,
      excludeId: item.id
    });
    if (!uniqueCheck.ok) return res.status(uniqueCheck.status).json({ success: false, message: uniqueCheck.message });
  }

  const before = { ...item };
  ["plant_section_id", "tag_code", "equipment_name", "criticality", "status"].forEach((k) => {
    if (req.body[k] !== undefined) item[k] = req.body[k];
  });
  req.store.audit(req.db, actor, "equipment_tag", item.id, "ADMIN_EQUIPMENT_TAG_UPDATED", before, item);
  res.json({ success: true, data: enrichEquipmentTag(req.db, item) });
};

// ── Catalog Items (negative-price guard enforced twice: schema + here) ──
export const createCatalogItem = (req, res) => {
  const actor = getActor(req);
  try {
    const item = createCatalogItemRecord({ db: req.db, store: req.store, actor, input: req.body });
    res.json({ success: true, data: item });
  } catch (error) {
    if (error instanceof MasterDataRuleError) {
      return res.status(400).json({ success: false, message: error.message });
    }
    throw error;
  }
};

export const updateCatalogItem = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageCatalog");
  const item = req.db.catalog_items.find((c) => c.id === req.params.id);
  if (!item) return res.status(404).json({ success: false, message: "Catalog item not found." });
  if (req.body.unit_price !== undefined && Number(req.body.unit_price) < 0) {
    return res.status(400).json({ success: false, message: "Unit price cannot be negative." });
  }
  const before = { ...item };
  ["item_code", "item_name", "category", "unit_of_measure", "unit_price", "material_grade", "dimensions"].forEach((k) => {
    if (req.body[k] !== undefined) item[k] = req.body[k];
  });
  req.store.audit(req.db, actor, "catalog_item", item.id, "ADMIN_CATALOG_ITEM_UPDATED", before, item);
  res.json({ success: true, data: item });
};

// ── Company Profile (read open to any authenticated user for document
//    headers; write gated to manageCompanyProfile) ──
export const getCompanyProfile = (req, res) => {
  res.json({ success: true, data: req.db.company_profile || {} });
};

export const updateCompanyProfile = (req, res) => {
  const actor = getActor(req);
  requirePermission(actor, "manageCompanyProfile");
  const before = { ...req.db.company_profile };
  const profileChanges = Object.fromEntries(
    Object.entries(req.body).filter(([key]) => key !== "pastel_mapping" && key !== "pastel_rehearsal_mapping")
  );
  req.db.company_profile = { ...before, ...profileChanges };
  req.store.audit(req.db, actor, "company_profile", "company_profile", "ADMIN_COMPANY_PROFILE_UPDATED", before, req.db.company_profile);
  res.json({ success: true, data: req.db.company_profile });
};

// Read-only list of Sales staff for the Client Directory's "Sales access" control.
// Admin and Management may assign ownership (assignCommercialOwnership below), but
// only Admin may read the full user list (GET /users), so Management had no way to
// see who the Sales users are. This returns only what that control needs: each Sales
// user's id, name, email and whether the account is active. Inactive Sales users are
// listed so a client can still show a former owner's name; the screen offers only
// active ones, and assignCommercialOwnership refuses anyone else. Nothing is written.
export function listCommercialOwnershipSalesPeople(req, res) {
  const actor = (req.db.users || []).find((u) => u.id === req.user?.id);
  if (!hasPermission(actor, "manageCommercialOwnership")) {
    return res.status(403).json({ success: false, message: "Only Admin or Management can see which salesperson looks after each client." });
  }
  const label = (person) => (person.name || person.email || person.id).toLowerCase();
  const data = (req.db.users || [])
    .filter((u) => u.role === roles.SALES)
    .map((u) => ({ id: u.id, name: u.name || "", email: u.email || "", is_active: u.is_active !== false }))
    .sort((a, b) => label(a).localeCompare(label(b)));
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data });
}

export function assignCommercialOwnership(req, res) {
  const actor = (req.db.users || []).find((u) => u.id === req.user?.id);
  if (!hasPermission(actor, "manageCommercialOwnership")) {
    return res.status(403).json({ success: false, message: "Only Admin or Management can assign commercial ownership." });
  }

  const parsed = AssignCommercialOwnershipSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, message: parsed.error.issues?.[0]?.message || "Invalid payload" });
  }

  const { target_entity, target_id, owner_id, account_team_user_ids, reason } = parsed.data;

  // Validate primary owner is an active Sales user. null means "no salesperson": the schema allows
  // it for a client only, and only with an empty team, so afterwards no Sales user has the client.
  if (owner_id !== null) {
    const primaryOwner = (req.db.users || []).find((u) => u.id === owner_id);
    if (!primaryOwner || primaryOwner.role !== roles.SALES || primaryOwner.is_active === false) {
      return res.status(400).json({ success: false, message: "Target owner must be an active Sales user." });
    }
  }

  // Validate every account-team member is an active Sales user
  for (const teamUserId of account_team_user_ids) {
    const teamUser = (req.db.users || []).find((u) => u.id === teamUserId);
    if (!teamUser || teamUser.role !== roles.SALES || teamUser.is_active === false) {
      return res.status(400).json({ success: false, message: `Account team member ${teamUserId} must be an active Sales user.` });
    }
  }

  let targetRecord = null;
  let previous = null;

  if (target_entity === "client") {
    targetRecord = (req.db.clients || []).find((c) => c.id === target_id);
    if (!targetRecord) return res.status(404).json({ success: false, message: "Client not found." });
    previous = {
      primary_sales_owner_id: targetRecord.primary_sales_owner_id || null,
      account_team_user_ids: targetRecord.account_team_user_ids || []
    };
    targetRecord.primary_sales_owner_id = owner_id;
    targetRecord.account_team_user_ids = account_team_user_ids;
  } else if (target_entity === "quote") {
    targetRecord = (req.db.quotes || []).find((q) => q.id === target_id);
    if (!targetRecord) return res.status(404).json({ success: false, message: "Quote not found." });
    previous = {
      sales_owner_id: targetRecord.sales_owner_id || null,
      account_team_user_ids: targetRecord.account_team_user_ids || []
    };
    targetRecord.sales_owner_id = owner_id;
    targetRecord.account_team_user_ids = account_team_user_ids;
  }

  const current = target_entity === "client"
    ? { primary_sales_owner_id: owner_id, account_team_user_ids, reason }
    : { sales_owner_id: owner_id, account_team_user_ids, reason };

  req.store.audit(req.db, actor, target_entity, target_id, "COMMERCIAL_OWNERSHIP_ASSIGNED", previous, current);

  res.json({ success: true, data: targetRecord });
};
