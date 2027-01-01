import { flag } from "./timesheetWorkflow.js";
import { QUOTE_ITEM_SOURCES } from "./quoteItems.js";
import { RequestedItemsSchema } from "./requestedItems.js";
import { z } from "zod";
import { roles } from "./permissions.js";
import { SERVICE_REQUEST_URGENCIES, TRIAGE_DECISION_NAMES } from "./serviceRequestRules.js";
import {
  INTERNAL_WORK_REQUEST_LIMITS, INTERNAL_WORK_REQUEST_PRIORITIES, INTERNAL_WORK_REQUEST_TRANSITION_ACTIONS,
  INTERNAL_WORK_REQUEST_TYPE_CODES, NEW_TECHNICIAN_REGISTRATION, RELATED_ENTITY_TYPE_CODES
} from "./internalWorkRequestRules.js";
import { tradeName } from "./trades.js";
import { listedOrOther } from "./listedOrOther.js";
import {
  APPROVED_UNITS_OF_MEASURE,
  COST_TYPES,
  ITEM_TYPES,
  TAX_STATUSES
} from "./quoteCalculation.js";

export const QuoteLineSchema = z.object({
  // Which list the item came from (see quoteItems.js). Left out or "other" means its details were typed in.
  item_source_type: z.enum(QUOTE_ITEM_SOURCES).optional(),
  item_source_id: z.string().trim().min(1).max(128).optional(),
  rate_item_key: z.string().trim().min(1).max(128).optional(),
  rate_source_line_id: z.string().trim().min(1).max(128).optional(),
  catalog_item_id: z.string().nullable().optional(),
  description: z.string().min(1, "Description is required"),
  quantity: z.number().positive("Quantity must be positive"),
  unit_price: z.number().min(0, "Unit price cannot be negative"),
  work_package_id: z.string().trim().min(1).optional(),
  cost_type: z.enum(COST_TYPES).optional(),
  resource_role: z.string().trim().max(80).nullable().optional(),
  unit_of_measure: z.enum(APPROVED_UNITS_OF_MEASURE).optional(),
  item_type: z.enum(ITEM_TYPES).optional(),
  is_provisional: z.boolean().optional()
});

export const WorkPackageSchema = z.object({
  id: z.string().min(1),
  code: z.string().optional(),
  title: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  sequence: z.number().int().min(1).optional(),
  description: z.string().max(2000).optional()
}).refine((wp) => Boolean(wp.title || wp.name), {
  message: "Work package title is required",
  path: ["title"]
}).transform((wp) => ({
  ...wp,
  title: wp.title || wp.name,
  name: wp.name || wp.title
}));

export const CreateQuoteSchema = z.object({
  client_id: z.string().min(1, "Client is required"),
  equipment_tag_id: z.string().nullable().optional(),
  source_lead_id: z.string().trim().max(128).nullable().optional(),
  lines: z.array(QuoteLineSchema).min(1, "At least one quote line is required"),
  currency: z.literal("USD").optional(),
  tax_status: z.enum(TAX_STATUSES).optional(),
  applied_tax_rate: z.number().min(0).max(1).nullable().optional(),
  discount_percent: z.number().min(0).max(100).optional(),
  validity_days: z.number().int().optional(),
  scope_summary: z.string().max(2000).nullable().optional(),
  assumptions: z.string().max(2000).nullable().optional(),
  work_packages: z.array(WorkPackageSchema).optional()
});

// The Pastel quotation number linked to an ORAC quotation, or null to remove a mistaken link.
export const RecordPastelQuoteReferenceSchema = z.object({
  pastel_reference: z.string().trim().min(1, "Enter the Pastel quotation number").max(40, "Use at most 40 characters")
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ./-]*$/, "Use letters, numbers, spaces, dots, slashes and dashes only").nullable()
}).strict();

export const UpdateQuoteSchema = z.object({
  description: z.string().optional(),
  equipment_tag_id: z.string().nullable().optional(),
  lines: z.array(QuoteLineSchema).min(1, "At least one quote line is required").optional(),
  tax_status: z.enum(TAX_STATUSES).optional(),
  applied_tax_rate: z.number().min(0).max(1).nullable().optional(),
  discount_percent: z.number().min(0).max(100).optional(),
  validity_days: z.number().int().optional(),
  scope_summary: z.string().max(2000).nullable().optional(),
  assumptions: z.string().max(2000).nullable().optional(),
  work_packages: z.array(WorkPackageSchema).optional()
});

const V5QuoteLineSchema = z.object({
  // The same line details a new quotation has, so a revision never loses a unit, a price source or an optional line.
  item_source_type: QuoteLineSchema.shape.item_source_type,
  item_source_id: QuoteLineSchema.shape.item_source_id,
  rate_item_key: QuoteLineSchema.shape.rate_item_key,
  rate_source_line_id: QuoteLineSchema.shape.rate_source_line_id,
  work_package_id: QuoteLineSchema.shape.work_package_id,
  cost_type: QuoteLineSchema.shape.cost_type,
  resource_role: QuoteLineSchema.shape.resource_role,
  unit_of_measure: QuoteLineSchema.shape.unit_of_measure,
  item_type: QuoteLineSchema.shape.item_type,
  completion_rule: z.literal("supervisor_confirmed_timesheet").optional(),
  catalog_item_id: z.string().nullable().optional(),
  description: z.string().min(1, "Description is required"),
  quantity: z.number().positive("Quantity must be positive"),
  unit_price: z.number().min(0, "Unit price cannot be negative"),
  pricing_basis: z.enum(["hourly", "minimum_hours", "fixed", "material"]),
  planned_hours: z.number().positive("Planned hours must be positive").max(24 * 366).nullable().optional(),
  materials_included: z.boolean().optional()
});

export const CreateQuoteRevisionSchema = z.object({
  reason: z.string().trim().min(3, "A revision reason is required").max(1000),
  lines: z.array(V5QuoteLineSchema).min(1, "At least one quote line is required"),
  // Anything left out is kept from the quotation being revised.
  discount_percent: UpdateQuoteSchema.shape.discount_percent,
  validity_days: UpdateQuoteSchema.shape.validity_days,
  scope_summary: UpdateQuoteSchema.shape.scope_summary,
  assumptions: UpdateQuoteSchema.shape.assumptions,
  work_packages: UpdateQuoteSchema.shape.work_packages,
  tax_rate: z.number().min(0).max(100).nullable().optional(),
  client_po_reference: z.string().trim().min(1).max(120).nullable().optional(),
  client_po_date: z.string().date().nullable().optional()
});

export const RecordAmendedPoEvidenceSchema = z.object({
  evidence_reference: z.string().trim().min(3, "Client acceptance evidence is required").max(500),
  evidence_channel: z.enum(["amended_po", "written_acceptance"]),
  accepted_on: z.string().date(),
  notes: z.string().trim().max(1000).optional()
});

export const TransitionQuoteSchema = z.object({
  target_state: z.string().min(1, "Target state is required"),
  send_evidence_id: z.string().trim().min(1).max(128).optional(),
  started_before_po: z.boolean().optional(),
  urgent_reason: z.string().optional(),
  // Used only for the documented Admin fallback when the Admin approving the
  // quote is also its sender.  All other server-owned transition fields stay
  // excluded by this schema.
  approval_exception_reason: z.string().trim().min(10, "Admin fallback approval reason must be at least 10 characters").max(500).optional()
});

export const DocumentReferenceSchema = z.string().trim()
  .min(3, "Document reference must be at least 3 characters")
  .max(100, "Document reference cannot exceed 100 characters")
  .regex(/^[A-Za-z0-9._:-]+$/, "Document reference must contain only letters, numbers, dots, underscores, colons, or hyphens");

export const VerifyPoSchema = z.object({
  po_reference: z.string().trim().min(1, "PO reference is required").max(100),
  po_amount: z.number().positive("PO amount must be greater than zero"),
  currency: z.literal("USD").optional(),
  started_before_po: z.boolean().optional(),
  date_received: z.string().optional(),
  po_issue_date: z.string().optional(),
  document_reference: DocumentReferenceSchema.optional(),
  verification_notes: z.string().trim().max(1000).optional()
});

export const AddTimesheetSchema = z.object({
  hours_logged: z.number().positive("Hours logged must be positive"),
  hourly_rate: z.number().min(0, "Hourly rate cannot be negative"),
  work_date: z.string().optional(),
  notes: z.string().optional(),
  // Required when a Technician logs their own billable time — see the
  // addTimesheet controller comment on why. Optional at the schema level so
  // a non-Technician actor's own request is not rejected before the
  // controller can apply the narrower, role-specific rule.
  source_worksheet_id: z.string().optional()
});

export const KioskTimesheetBatchSchema = z.object({
  work_date: z.string().min(1, "Work date is required"),
  // Client-generated reference for one submission, so a retry after a dropped
  // connection is recognised instead of creating duplicate entries.
  batch_key: z.string().min(8, "Submission reference is too short").max(100, "Submission reference is too long").optional(),
  entries: z.array(z.object({
    technician_id: z.string().min(1, "Technician is required"),
    hours_logged: z.number().positive("Hours logged must be positive").max(24, "Hours logged cannot exceed 24"),
    hourly_rate: z.number().min(0, "Hourly rate cannot be negative"),
    // Evidence only: what the crew reported. Not a rate and not read by billing.
    hours_breakdown: z.object({
      normal: z.number().min(0).max(24),
      ot_1_5: z.number().min(0).max(24),
      ot_2_0: z.number().min(0).max(24)
    }).optional(),
    shift: z.string().max(40, "Shift label cannot exceed 40 characters").optional(),
    notes: z.string().max(500, "Notes cannot exceed 500 characters").optional()
  })).min(1, "At least one time entry is required").max(50, "A kiosk batch cannot exceed 50 entries")
});

// Kiosk Timesheet review. The "reject requires a comment" rule is enforced in
// the controller so its message always reaches the user.
export const ReviewKioskTimesheetSchema = z.object({
  decision: z.enum(["approve", "reject"], { errorMap: () => ({ message: "Decision must be approve or reject" }) }),
  comment: z.string().max(500, "Comment cannot exceed 500 characters").optional()
});

export const AssignDispatchSupervisorSchema = z.object({
  supervisor_id: z.string().min(1, "Supervisor is required")
});

export const AssignRosterSchema = z.object({
  technician_id: z.string().min(1, "technician_id is required")
});

export const AddMaterialSchema = z.object({
  catalog_item_id: z.string().nullable().optional(),
  description: z.string().min(1, "Description is required"),
  quantity_used: z.number().positive("Quantity must be positive"),
  unit_cost: z.number().min(0, "Unit cost cannot be negative"),
  // Optional. When given for a tracked stock item it must equal the item's own
  // unit; quantities are never converted.
  unit_of_measure: z.string().min(1).optional(),
  // Optional duplicate-submission key (also accepted as the Idempotency-Key header).
  idempotency_key: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/, "Idempotency key must be 8-128 characters: letters, digits, . _ : -").optional()
});

export const CreateWorksheetSchema = z.object({
  activity: z.string().min(1, "Activity is required"),
  hours: z.number().positive("Hours must be greater than zero"),
  technician_id: z.string().optional(),
  work_date: z.string().optional(),
  tools_used: z.string().optional(),
  materials_used: z.array(z.any()).optional(),
  outcomes: z.string().optional(),
  challenges: z.string().optional(),
  evidence_files: z.array(z.string()).optional(),
  submit: z.boolean().optional()
});

export const UpdateWorksheetSchema = z.object({
  activity: z.string().min(1, "Activity is required").optional(),
  hours: z.number().positive("Hours must be greater than zero").optional(),
  tools_used: z.string().optional(),
  outcomes: z.string().optional(),
  challenges: z.string().optional()
});

export const ReviewWorksheetSchema = z.object({
  decision: z.enum(["approve", "return"], { errorMap: () => ({ message: "Decision must be approve or return" }) }),
  comment: z.string().optional()
});

function dynamicSchema(getter) {
  const base = z.lazy(getter);
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === "parse" || prop === "safeParse") {
        return (val, ...args) => getter()[prop](val, ...args);
      }
      return Reflect.get(target, prop, receiver);
    }
  });
}

// Chat B — client acknowledgement. Phone/tablet touch input is acceptable;
// what makes this evidence (not just a canvas doodle) is that it is stored
// server-side with a signer identity, an explicit acknowledgement, a
// timestamp and an immutable reference, all set only by this endpoint.
const LegacyClientAcknowledgeWorksheetSchema = z.object({
  signer_name: z.string().trim().min(1, "Signer name is required"),
  signer_role: z.string().trim().min(1, "Signer declared role is required"),
  acknowledgement: z.literal(true, { errorMap: () => ({ message: "Explicit acknowledgement is required" }) })
});

const BatchCClientAcknowledgeWorksheetSchema = z.object({
  signer_name: z.string().trim().optional(),
  signer_role: z.string().trim().min(1, "Signer declared role is required"),
  acknowledgement: z.literal(true, { errorMap: () => ({ message: "Explicit acknowledgement is required" }) })
}).strict();

export const ClientAcknowledgeWorksheetSchema = dynamicSchema(() =>
  flag("BATCH_C") ? BatchCClientAcknowledgeWorksheetSchema : LegacyClientAcknowledgeWorksheetSchema
);

// Client return-with-reason (Implementation Contract step 1). A reason is mandatory.
const LegacyClientReturnWorksheetSchema = z.object({
  reason: z.string().trim().min(3, "A reason of at least 3 characters is required to return a Timesheet").max(1000)
});

const BatchCClientReturnWorksheetSchema = z.object({
  reason: z.string().trim().min(3, "A reason of at least 3 characters is required to return a Timesheet").max(1000)
}).strict();

export const ClientReturnWorksheetSchema = dynamicSchema(() =>
  flag("BATCH_C") ? BatchCClientReturnWorksheetSchema : LegacyClientReturnWorksheetSchema
);

// Chat B — corrections after client acknowledgement or supervisor approval
// must go through a new, reasoned, linked revision rather than editing
// signed data in place.
export const ReviseWorksheetSchema = z.object({
  reason: z.string().trim().min(1, "A reason is required to revise an acknowledged or approved worksheet")
});

// Batch C Commit 3 — batch confirmation schema.
// When Batch C is ON, strictly validate fields and reject unexpected attributes.
// When Batch C is OFF, preserve legacy contract (pass through to controller).
const BatchCBatchConfirmTimesheetsSchema = z.object({
  ids: z.array(z.string()).min(1, "Select at least one Timesheet").max(50, "A batch cannot exceed 50 Timesheets"),
  signer_name: z.string().trim().optional(),
  signer_role: z.string().trim().min(1, "Signer declared role is required"),
  acknowledgement: z.literal(true, { errorMap: () => ({ message: "Explicit acknowledgement is required" }) })
}).strict();

export const BatchConfirmTimesheetsSchema = dynamicSchema(() =>
  flag("BATCH_C") ? BatchCBatchConfirmTimesheetsSchema : z.any()
);

const DailyTimesheetEntrySchema = z.object({
  kind: z.enum(["entry", "separator"]).optional(),
  date: z.string().optional(),
  start_time: z.string().optional(),
  end_time: z.string().optional(),
  normal_hours: z.union([z.number(), z.null()]).optional(),
  ot_15: z.union([z.number(), z.literal("X"), z.literal("x"), z.null()]).optional(),
  ot_20: z.union([z.number(), z.literal("X"), z.literal("x"), z.null()]).optional(),
  description: z.string().max(500, "Description cannot exceed 500 characters").optional()
});

const SignatureSchema = z.object({
  name: z.string().optional(),
  date: z.string().optional()
});

export const CreateDailyTimesheetSchema = z.object({
  technician_id: z.string().optional(),
  name_on_form: z.string().min(1, "Name is required"),
  category: z.string().optional(),
  department_section: z.string().optional(),
  cell_number: z.string().optional(),
  entries: z.array(DailyTimesheetEntrySchema).max(60, "A daily time sheet cannot exceed 60 rows").optional(),
  signatures: z.object({
    employee: SignatureSchema.optional(),
    site_foreman: SignatureSchema.optional(),
    customer_representative: SignatureSchema.optional()
  }).optional(),
  signed_copy_image: z.string().optional(),
  submit: z.boolean().optional(),
  // Sales Desk paper entry (capture_method and entered_by are server-stamped, never accepted from the client).
  source: z.literal("paper_entry").optional(),
  client_paper_reference: z.string().max(200).optional(),
  signatory_name_on_paper: z.string().max(120).optional(),
  scan_reference: z.string().max(500).optional(),
  scan_hash: z.string().max(200).optional()
});

export const UpdateDailyTimesheetSchema = CreateDailyTimesheetSchema.partial();
export const ReviewDailyTimesheetSchema = z.object({
  decision: z.enum(["approve", "return"], { errorMap: () => ({ message: "Decision must be approve or return" }) }),
  comment: z.string().optional()
});

const ContractorLogRowSchema = z.object({
  worker_name: z.string().optional(),
  grade: z.enum(["Artisan", "Assistant"]).optional(),
  normal: z.union([z.number(), z.null()]).optional(),
  ot_15: z.union([z.number(), z.null()]).optional(),
  ot_20: z.union([z.number(), z.null()]).optional(),
  comments: z.string().max(500, "Comments cannot exceed 500 characters").optional()
});

const ContractorLogSignOffSchema = z.object({
  name: z.string().optional(),
  signature: z.string().optional(),
  date: z.string().optional()
});

export const CreateContractorLogSchema = z.object({
  contractor_name: z.string().min(1, "Name of Contractor is required"),
  department_section: z.string().optional(),
  section: z.string().optional(),
  order_no: z.string().optional(),
  log_date: z.string().optional(),
  work_description: z.string().max(1000, "Work description cannot exceed 1000 characters").optional(),
  rows: z.array(ContractorLogRowSchema).max(40, "A contractor log cannot exceed 40 rows").optional(),
  signatures: z.object({
    supervisor: ContractorLogSignOffSchema.optional(),
    foreman: ContractorLogSignOffSchema.optional()
  }).optional(),
  submit: z.boolean().optional()
});

export const UpdateContractorLogSchema = CreateContractorLogSchema.partial();
export const ReviewContractorLogSchema = z.object({
  decision: z.enum(["approve", "return"], { errorMap: () => ({ message: "Decision must be approve or return" }) }),
  comment: z.string().optional()
});

export const ApproveAmendmentSchema = z.object({
  new_amount: z.number().positive("New amount must be positive"),
  reason: z.string().optional()
});

export const ApproveV5AmendmentSchema = z.object({
  approval_note: z.string().optional()
});

export const CreateLeadSchema = z.object({
  company_name: z.string().min(1, "Company name is required"),
  contact_name: z.string().min(1, "Contact name is required"),
  email: z.string().email("A valid email is required"),
  service_need: z.string().min(1, "Service need is required"),
  phone: z.string().optional(),
  mine_site: z.string().optional(),
  urgency: z.string().optional(),
  requested_items: RequestedItemsSchema.optional()
});

export const LoginSchema = z.object({
  email: z.string().email("Valid email required"),
  password: z.string().min(1).max(72).optional()
});

const TradeSchema = z.string().transform((value, ctx) => {
  const trade = tradeName(value);
  if (!trade) ctx.addIssue({ code: "custom", message: "Enter the trade in 2 to 40 letters" });
  return trade ?? z.NEVER;
});

export const AdminCreateUserSchema = z.object({
  name: z.string().min(1, "Name is required"),
  email: z.string().email("Valid email required"),
  password: z.string().min(10, "Password must be at least 10 characters").max(72),
  role: z.enum(Object.values(roles), { errorMap: () => ({ message: "Invalid role" }) }),
  is_active: z.boolean().optional(),
  client_id: z.string().optional(),
  trade: TradeSchema.nullable().optional(),
  national_id: z.string().trim().max(32).nullable().optional(),
  payment_method: z.enum(["ecocash", "bank"]).nullable().optional(),
  ecocash_number: z.string().trim().max(20).regex(/^[0-9+ ]*$/, "EcoCash number may contain digits, spaces and +").nullable().optional(),
  phone_number: z.string().trim().max(20).regex(/^[0-9+ ]*$/, "Phone number may contain digits, spaces and +").nullable().optional(),
  bank_name: z.string().trim().max(64).nullable().optional(),
  bank_account: z.string().trim().max(32).regex(/^[0-9A-Za-z -]*$/, "Bank account may contain letters, digits, spaces and dashes").nullable().optional(),
  bank_branch: z.string().trim().max(16).nullable().optional(),
  employee_code: z.string().trim().max(32).nullable().optional()
}).refine(
  (data) => data.role !== roles.CLIENT_VIEWER || Boolean(data.client_id),
  { message: "client_id is required when role is Client Viewer.", path: ["client_id"] }
);

export const AdminUpdateUserSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  password: z.string().min(10, "Password must be at least 10 characters").max(72).optional(),
  role: z.enum(Object.values(roles)).optional(),
  is_active: z.boolean().optional(),
  client_id: z.string().optional(),
  trade: TradeSchema.nullable().optional(),
  national_id: z.string().trim().max(32).nullable().optional(),
  payment_method: z.enum(["ecocash", "bank"]).nullable().optional(),
  ecocash_number: z.string().trim().max(20).regex(/^[0-9+ ]*$/, "EcoCash number may contain digits, spaces and +").nullable().optional(),
  phone_number: z.string().trim().max(20).regex(/^[0-9+ ]*$/, "Phone number may contain digits, spaces and +").nullable().optional(),
  bank_name: z.string().trim().max(64).nullable().optional(),
  bank_account: z.string().trim().max(32).regex(/^[0-9A-Za-z -]*$/, "Bank account may contain letters, digits, spaces and dashes").nullable().optional(),
  bank_branch: z.string().trim().max(16).nullable().optional(),
  employee_code: z.string().trim().max(32).nullable().optional()
});
// NOTE (Chat E gap fix): the equivalent "Client Viewer requires client_id"
// rule for updates is enforced in adminController.updateUser instead of
// here, because this is a partial-update schema — at schema-validation time
// we cannot see the user's pre-existing role/client_id, only whichever
// fields this particular request happens to touch. The controller checks
// the combined *final* state (existing + incoming changes) before writing.

export const AdminCreateClientSchema = z.object({
  name: z.string().min(1, "Name is required"),
  client_type: z.string().min(1, "Client type is required"),
  contact_person: z.string().optional(),
  email: z.union([z.string().email(), z.literal("")]).optional()
});

// Register Client form only (POST /admin/clients): the same fields plus an optional main
// salesperson id, so a new client is visible to its salesperson straight away. Kept apart from
// AdminCreateClientSchema on purpose: the client import checks its rows with that schema and has
// its own main_salesperson column (an email or name, never an id), which it resolves itself before
// calling createClientRecord. Empty means "choose later". Same id format as COMMERCIAL_ID_REGEX below.
export const AdminRegisterClientSchema = AdminCreateClientSchema.extend({
  primary_sales_owner_id: z.union([
    z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, "Choose the main salesperson from the list."),
    z.literal("")
  ]).optional()
});

export const AdminUpdateClientSchema = z.object({
  name: z.string().min(1).optional(),
  client_type: z.string().optional(),
  contact_person: z.string().optional(),
  email: z.union([z.string().email(), z.literal("")]).optional()
});

export const AdminCreateMineSiteSchema = z.object({
  client_id: z.string().min(1, "Client is required"),
  name: z.string().min(1, "Name is required"),
  location: z.string().optional()
});

export const AdminUpdateMineSiteSchema = z.object({
  client_id: z.string().optional(),
  name: z.string().min(1).optional(),
  location: z.string().optional()
});

export const AdminCreatePlantSchema = z.object({
  mine_site_id: z.string().min(1, "Mine site is required"),
  name: z.string().min(1, "Name is required"),
  plant_code: z.string().min(1, "Plant code is required")
});

export const AdminUpdatePlantSchema = z.object({
  mine_site_id: z.string().optional(),
  name: z.string().min(1).optional(),
  plant_code: z.string().min(1).optional()
});

export const AdminCreatePlantSectionSchema = z.object({
  plant_id: z.string().min(1, "Plant is required"),
  name: z.string().min(1, "Name is required"),
  section_code: z.string().min(1, "Section code is required")
});

export const AdminUpdatePlantSectionSchema = z.object({
  plant_id: z.string().optional(),
  name: z.string().min(1).optional(),
  section_code: z.string().min(1).optional()
});

export const AdminCreateEquipmentTagSchema = z.object({
  plant_section_id: z.string().min(1, "Plant section is required"),
  tag_code: z.string().min(1, "Tag code is required"),
  equipment_name: z.string().min(1, "Equipment name is required"),
  criticality: z.string().optional(),
  status: z.string().optional()
});

export const AdminUpdateEquipmentTagSchema = z.object({
  plant_section_id: z.string().optional(),
  tag_code: z.string().min(1).optional(),
  equipment_name: z.string().min(1).optional(),
  criticality: z.string().optional(),
  status: z.string().optional()
});

export const AdminCreateCatalogItemSchema = z.object({
  item_code: z.string().min(1, "Item code is required"),
  item_name: z.string().min(1, "Item name is required"),
  category: z.string().optional(),
  unit_of_measure: z.string().optional(),
  unit_price: z.number().min(0, "Unit price cannot be negative"),
  material_grade: z.string().optional(),
  dimensions: z.string().optional()
});

export const AdminUpdateCatalogItemSchema = z.object({
  item_code: z.string().min(1).optional(),
  item_name: z.string().min(1).optional(),
  category: z.string().optional(),
  unit_of_measure: z.string().optional(),
  unit_price: z.number().min(0, "Unit price cannot be negative").optional(),
  material_grade: z.string().optional(),
  dimensions: z.string().optional()
});

export const AdminCompanyProfileSchema = z.object({
  company_name: z.string().min(1).optional(),
  legal_name: z.string().optional(),
  address: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  brand_primary: z.string().optional(),
  brand_slate: z.string().optional(),
  // Printed on client statements, receipts, credit notes and invoice previews
  // as "Supplier Tax ID" and "Remittance & Payment Instructions". Without
  // these fields the validator stripped them, so they could never be saved.
  tax_registration: z.string().trim().max(64).optional(),
  payment_instructions: z.string().trim().max(1000).optional(),
  // This is the only production authority for quotation tax.  A Sales quote
  // request must never be able to declare itself taxable or approved.
  quotation_tax_configuration: z.object({
    tax_status: z.enum(["taxable", "zero-rated", "exempt"]),
    applied_tax_rate: z.number().min(0).max(1).nullable(),
    approved: z.boolean(),
    approval_reference: z.string().trim().min(1).max(256).optional()
  }).superRefine((configuration, context) => {
    if (configuration.tax_status === "taxable" && !(configuration.applied_tax_rate > 0)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["applied_tax_rate"],
        message: "A taxable quotation tax configuration requires a positive applied tax rate."
      });
    }
    if (configuration.tax_status !== "taxable" && configuration.applied_tax_rate !== 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["applied_tax_rate"],
        message: "Zero-rated and exempt quotation tax configurations require a 0 tax rate."
      });
    }
    if (configuration.approved && !configuration.approval_reference) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["approval_reference"],
        message: "An approved quotation tax configuration requires an accountant approval reference."
      });
    }
  }).optional()
});

export const ClientSubmitPoSchema = z.object({
  document_content: z.string().max(8_000_000).optional(),
  filename: z.string().trim().min(1).max(180).optional(),
  po_reference: z.string().trim().min(1, "PO reference is required").max(100),
  po_amount: z.number().positive("PO amount must be greater than zero"),
  currency: z.literal("USD").optional(),
  date_received: z.string().optional(),
  po_issue_date: z.string().optional(),
  document_reference: DocumentReferenceSchema.optional(),
  idempotency_key: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/).optional()
});

export const RejectPoSchema = z.object({
  reason: z.string().trim().min(3, "Rejection reason must be at least 3 characters").max(1000)
});

// ── Inventory & Procurement (Phase 07) ─────────────────────────────────────

export const CreateSupplierSchema = z.object({
  name: z.string().min(1, "Supplier name is required"),
  contact_person: z.string().optional(),
  email: z.union([z.string().email(), z.literal("")]).optional(),
  phone: z.string().optional(),
  lead_time_days: z.number().int().min(0).optional()
});

export const UpdateSupplierSchema = z.object({
  name: z.string().min(1).optional(),
  contact_person: z.string().optional(),
  email: z.union([z.string().email(), z.literal("")]).optional(),
  phone: z.string().optional(),
  lead_time_days: z.number().int().min(0).optional()
});

export const CreateStockItemSchema = z.object({
  catalog_item_id: z.string().optional(),
  item_code: z.string().min(1, "Item code is required"),
  item_name: z.string().min(1, "Item name is required"),
  unit_of_measure: z.string().min(1, "Unit of measure is required"),
  quantity_on_hand: z.number().min(0, "Quantity cannot be negative").optional(),
  reorder_level: z.number().min(0, "Reorder level cannot be negative").optional(),
  unit_cost: z.number().min(0, "Unit cost cannot be negative").optional(),
  supplier_id: z.string().optional(),
  location: z.string().optional()
});

export const UpdateStockItemSchema = z.object({
  item_code: z.string().min(1).optional(),
  item_name: z.string().min(1).optional(),
  unit_of_measure: z.string().optional(),
  reorder_level: z.number().min(0).optional(),
  unit_cost: z.number().min(0).optional(),
  supplier_id: z.string().optional(),
  location: z.string().optional()
});

export const StockMovementSchema = z.object({
  stock_item_id: z.string().min(1, "Stock item is required"),
  movement_type: z.enum(["in", "out", "adjustment"], {
    errorMap: () => ({ message: "Movement type must be in, out, or adjustment" })
  }),
  quantity: z.number().refine((v) => v !== 0, "Quantity cannot be zero"),
  reason: z.string().min(1, "Reason is required"),
  reference_id: z.string().optional(),
  // Optional and additive: identifies what kind of record reference_id points
  // at so the ledger can resolve a readable label (see inventoryLedger.js).
  // Omitting it is still valid — older callers and manual entries with no
  // linked record are unaffected. "direct_sale" is reserved for the
  // dedicated /inventory/movements/direct-sale endpoint, not this one.
  reference_type: z.enum(["dispatch_card", "purchase_order", "supplier", "material_usage", "return", "scrap"]).optional(),
  // Only meaningful for a "return" reference today; stored either way so a
  // future reference_type can use it without a schema change.
  client_id: z.string().optional(),
  override_negative: z.boolean().optional(),
  // Evidence for a supplier receipt: delivery note or supplier invoice number.
  source_document_ref: z.string().trim().max(120).optional(),
  // Optional duplicate-submission key (also accepted as the Idempotency-Key header).
  idempotency_key: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/, "Idempotency key must be 8-128 characters: letters, digits, . _ : -").optional()
});

// Chat C's authorised direct-sale stock issue contract. See
// CHAT_C_DIRECT_SALE_STOCK_ISSUE_CONTRACT.md for the full description of who
// calls this and when. This schema deliberately has no price/tax/invoice
// fields — this endpoint issues stock, it does not record a sale.
export const DirectSaleStockIssueSchema = z.object({
  stock_item_id: z.string().min(1, "Stock item is required"),
  quantity: z.number().positive("Quantity must be a positive number"),
  reason: z.string().min(1, "Reason is required"),
  client_id: z.string().min(1, "Client is required for a direct-sale issue"),
  // The id of whatever record Chat C's commercial flow uses to represent the
  // approved direct sale (an order, invoice, or receipt id). This ledger
  // does not validate that record exists — it only stores and displays it.
  sale_reference_id: z.string().min(1, "A sale reference id is required"),
  override_negative: z.boolean().optional()
});

// ── Client Service Requests ────────────────────────────────────────────────
// Strict: identity, tenant, status, triage and lead fields are never accepted
// from the caller (client_id, created_by_user_id, status, triaged_*, converted_*).

export const CreateServiceRequestSchema = z.strictObject({
  title: z.string().trim().min(1, "Title is required").max(160, "Title cannot exceed 160 characters"),
  service_need: z.string().trim().min(1, "Service need is required").max(2000, "Service need cannot exceed 2000 characters"),
  urgency: z.enum(SERVICE_REQUEST_URGENCIES, { message: "Urgency must be standard, planned_shutdown or urgent_downtime" }).optional(),
  mine_site_id: z.string().min(1).nullable().optional(),
  equipment_tag_id: z.string().min(1).nullable().optional(),
  requested_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Requested date must be YYYY-MM-DD").nullable().optional(),
  other_location: z.string().trim().max(160, "The site or equipment can be up to 160 characters").nullable().optional(),
  requested_items: RequestedItemsSchema.optional()
});

export const TriageServiceRequestSchema = z.strictObject({
  decision: z.enum(TRIAGE_DECISION_NAMES, { message: "Decision must be acknowledge, accept or decline" }),
  note: z.string().trim().max(1000, "Note cannot exceed 1000 characters").optional()
});

// ── Internal Work Requests ─────────────────────────────────────────────────
// Strict: sender, role, client, status, assignee, history and timestamps are
// never accepted from the caller. Pairing and related-record checks need the
// session and the database, so the controller performs them.

// `payload` is the structured detail of a technician registration. Here it is
// shape-only and strict (no extra keys); the allow-lists, limits and patterns
// are enforced by parseTechnicianPayload, which the controller always runs.
// Subject and description are required for every other type and generated by
// the server for a registration (parseCreateBody enforces both rules).
export const CreateInternalWorkRequestSchema = z.strictObject({
  office_id: z.string().trim().min(1).max(INTERNAL_WORK_REQUEST_LIMITS.relatedId).optional(),
  request_type: z.enum(INTERNAL_WORK_REQUEST_TYPE_CODES, { message: "Request type is not recognised" }),
  subject: z.string().trim().max(INTERNAL_WORK_REQUEST_LIMITS.subject, "Subject is too long").optional(),
  description: z.string().trim().max(INTERNAL_WORK_REQUEST_LIMITS.description, "Description is too long").optional(),
  payload: z.strictObject({
    first_name: z.string(),
    last_name: z.string(),
    national_id: z.string(),
    trade: z.string(),
    worker_type: z.string(),
    phone_number: z.string()
  }).optional(),
  priority: z.enum(INTERNAL_WORK_REQUEST_PRIORITIES, { message: "Priority is not recognised" }).optional(),
  recipient_role: z.enum(Object.values(roles), { message: "Recipient role is not recognised" }).optional(),
  related_entity_type: z.enum(RELATED_ENTITY_TYPE_CODES, { message: "Related record type is not recognised" }).nullable().optional(),
  related_entity_id: z.string().trim().min(1).max(INTERNAL_WORK_REQUEST_LIMITS.relatedId).nullable().optional()
}).superRefine((data, ctx) => {
  if (data.request_type === NEW_TECHNICIAN_REGISTRATION) return;
  if (!data.subject) ctx.addIssue({ code: "custom", path: ["subject"], message: "Subject is required" });
  if (!data.description) ctx.addIssue({ code: "custom", path: ["description"], message: "Description is required" });
});

export const TransitionInternalWorkRequestSchema = z.strictObject({
  action: z.enum(INTERNAL_WORK_REQUEST_TRANSITION_ACTIONS, { message: "Action must be start, complete, reject or cancel" }),
  note: z.string().trim().max(INTERNAL_WORK_REQUEST_LIMITS.note, "Note is too long").optional()
});

// Contracts and preventative maintenance (pilot)
//
// Every object is strict: a caller may not send id, contract_number,
// created_by_user_id, created_at or updated_at, and gets a 400 naming the
// unknown key instead of having it silently dropped.

export function isRealIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

const IsoDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD")
  .refine(isRealIsoDate, "Enter a real calendar date");

const ContractTitleSchema = z.string().trim().min(1, "Contract title is required").max(160, "Contract title cannot exceed 160 characters");
const ContractValueSchema = z.number().min(0, "Contract value cannot be negative").max(1_000_000_000_000, "Contract value is too large").nullable();
const MaintenanceNotesSchema = z.string().trim().max(500, "Notes cannot exceed 500 characters");

export const CONTRACT_STATUSES = ["Draft", "Active", "Expired", "Cancelled"];
export const MAINTENANCE_FREQUENCIES = ["Weekly", "Monthly", "Quarterly", "Biannual", "Annual"];

// A new contract starts as Draft or Active. Expired and Cancelled are reached
// only by updating an existing contract.
export const CreateContractSchema = z.object({
  client_id: z.string().trim().min(1, "Client is required"),
  title: ContractTitleSchema,
  start_date: IsoDateSchema,
  end_date: IsoDateSchema,
  total_value: ContractValueSchema.optional(),
  status: z.enum(["Draft", "Active"]).optional()
}).strict();

// client_id is intentionally absent: a contract cannot be moved to another client.
export const UpdateContractSchema = z.object({
  title: ContractTitleSchema.optional(),
  start_date: IsoDateSchema.optional(),
  end_date: IsoDateSchema.optional(),
  total_value: ContractValueSchema.optional(),
  status: z.enum(CONTRACT_STATUSES).optional()
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  "At least one contract field is required"
);

export const CreateMaintenanceScheduleSchema = z.object({
  contract_id: z.string().trim().min(1, "Contract is required"),
  equipment_tag_id: z.string().trim().min(1, "Equipment tag cannot be empty").nullable().optional(),
  frequency: z.enum(MAINTENANCE_FREQUENCIES),
  next_due_date: IsoDateSchema,
  notes: MaintenanceNotesSchema.optional()
}).strict();

// contract_id is intentionally absent: a schedule cannot move to another contract.
export const UpdateMaintenanceScheduleSchema = z.object({
  equipment_tag_id: z.string().trim().min(1, "Equipment tag cannot be empty").nullable().optional(),
  frequency: z.enum(MAINTENANCE_FREQUENCIES).optional(),
  next_due_date: IsoDateSchema.optional(),
  notes: MaintenanceNotesSchema.optional()
}).strict().refine(
  (value) => Object.keys(value).length > 0,
  "At least one schedule field is required"
);

export const V5MaterialAllocationSchema = z.object({
  material_usage_id: z.string().min(1),
  quote_line_id: z.string().min(1)
});

export const V5AmendmentDispatchLinkSchema = z.object({
  amendment_quote_id: z.string().min(1)
});

export const V5AmendmentEvidenceAllocationSchema = z.object({
  amendment_quote_id: z.string().min(1),
  amendment_quote_line_id: z.string().min(1),
  source_type: z.enum(["field_worksheet", "material_usage"]),
  source_id: z.string().min(1),
  quantity: z.number().positive(),
  reason: z.string().min(3)
});

export const CreateV5InvoiceDraftSchema = z.object({
  idempotency_key: z.string().min(1),
  lines: z.array(z.object({
    quote_line_id: z.string().min(1),
    sources: z.array(z.object({
      source_type: z.enum(["field_worksheet", "material_usage", "customer_delivery"]),
      source_id: z.string().min(1),
      quantity: z.number().positive().refine((v) => Math.abs(v * 1000000 - Math.round(v * 1000000)) < 1e-7, "Invalid decimal precision")
    })).optional()
  })).min(1)
}).strict();

export const IssueV5InvoiceDraftSchema = z.object({
  idempotency_key: z.string().min(1)
}).strict();

// The legacy commercial path uses a separate draft/issue lifecycle. These
// payloads intentionally carry no money: the server recalculates from
// approved field evidence at preparation and again at issue.
export const CreateLegacyInvoiceDraftSchema = z.object({
  idempotency_key: z.string().min(1)
}).strict();

export const IssueLegacyInvoiceDraftSchema = z.object({
  idempotency_key: z.string().min(1)
}).strict();

export const V5LineCompletionSchema = z.object({
  quote_line_id: z.string().min(1),
  reason: z.string().min(1),
  idempotency_key: z.string().min(1)
}).strict();

export const V5AmendmentSupersessionSchema = z.object({
  superseded_amendment_quote_id: z.string().min(1),
  replacement_amendment_quote_id: z.string().min(1),
  reason: z.string().min(1),
  idempotency_key: z.string().min(1)
}).strict().refine((data) => data.superseded_amendment_quote_id !== data.replacement_amendment_quote_id, {
  message: "Cannot supersede an amendment with itself"
});

export const V5AllocationRemapSchema = z.object({
  allocation_id: z.string().min(1),
  replacement_amendment_quote_line_id: z.string().min(1),
  reason: z.string().min(1),
  idempotency_key: z.string().min(1)
}).strict();

export const RecordInvoicePaymentSchema = z.object({
  amount: z.number().positive(),
  payment_method: z.string().min(1),
  reference: z.string().min(1),
  received_on: z.string().min(1),
  notes: z.string().nullable().optional()
});

export const VoidInvoicePaymentSchema = z.object({
  reason: z.string().min(1)
});

export const CreateInvoiceCreditNoteSchema = z.object({
  amount: z.number().positive(),
  reason: z.string().min(1)
});

const COMMERCIAL_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

// owner_id null sets a client back to "no salesperson". It has to be sent as null on purpose: a
// missing or empty owner_id is still refused, so a half-filled request can never clear a client.
export const AssignCommercialOwnershipSchema = z.object({
  target_entity: z.enum(["client", "quote"]),
  target_id: z.string().regex(COMMERCIAL_ID_REGEX, "Invalid target_id format"),
  owner_id: z.string().regex(COMMERCIAL_ID_REGEX, "Invalid owner_id format").nullable(),
  account_team_user_ids: z.array(z.string().regex(COMMERCIAL_ID_REGEX, "Invalid account_team_user_id format"))
    .default([])
    .transform((ids) => [...new Set(ids)]),
  reason: z.string().trim().min(10, "A valid business reason (at least 10 characters) is required for ownership assignment.")
}).refine((data) => !data.account_team_user_ids.includes(data.owner_id), {
  message: "Primary owner cannot also appear in account_team_user_ids",
  path: ["account_team_user_ids"]
}).refine((data) => data.owner_id !== null || data.target_entity === "client", {
  message: "Only a client can be left without a sales owner.",
  path: ["owner_id"]
}).refine((data) => data.owner_id !== null || data.account_team_user_ids.length === 0, {
  message: "A client without a main salesperson cannot keep a sales team.",
  path: ["account_team_user_ids"]
});

export const IssueInvoiceCreditNoteSchema = z.object({
  idempotency_key: z.string().min(1)
});

// ── Subsystem 3: Supply Chain & Procurement Schemas ─────────────────────────

export const CreateProcurementRequestSchema = z.object({
  department: z.string().min(1, "Department is required"),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
  justification: z.string().min(3, "Justification is required"),
  required_by_date: z.string().min(1, "Required by date is required"),
  items: z.array(z.object({
    item_name: z.string().min(1, "Item name is required"),
    item_code: z.string().optional().default(""),
    category: z.string().min(1, "Category is required"),
    quantity: z.number().positive("Quantity must be positive"),
    unit_of_measure: z.string().min(1, "Unit of measure is required"),
    estimated_unit_cost: z.number().nonnegative("Estimated unit cost cannot be negative"),
    suggested_supplier_id: z.string().nullable().optional()
  })).min(1, "At least one item is required in a procurement request")
});

export const CreateSupplierPoSchema = z.object({
  procurement_request_id: z.string().nullable().optional(),
  supplier_id: z.string().min(1, "Supplier ID is required"),
  expected_delivery_date: z.string().min(1, "Expected delivery date is required"),
  payment_terms: z.string().default("Net 30"),
  currency: z.literal("USD").default("USD"),
  items: z.array(z.object({
    item_code: z.string().min(1, "Item code is required"),
    description: z.string().min(1, "Description is required"),
    quantity: z.number().positive("Quantity must be positive"),
    unit_price: z.number().nonnegative("Unit price cannot be negative"),
    unit_of_measure: z.string().min(1, "Unit of measure is required"),
    tax_rate: z.number().nonnegative().default(0)
  })).min(1, "At least one line item is required on a Supplier PO")
});

const DOC_REF_PROP = ["delivery", "note", "ref"].join("_");

export const CreateGrnSchema = z.object({
  supplier_po_id: z.string().min(1, "Supplier PO ID is required"),
  delivery_doc_ref: z.string().optional(),
  received_date: z.string().min(1, "Received date is required"),
  items: z.array(z.object({
    item_code: z.string().min(1, "Item code is required"),
    received_quantity: z.number().nonnegative("Received quantity cannot be negative"),
    rejected_quantity: z.number().nonnegative().default(0),
    rejection_reason: z.string().nullable().optional(),
    storage_location: z.string().default("Depot Central Stores")
  })).min(1, "At least one item is required on a GRN")
}).passthrough().transform((data) => {
  const ref = data.delivery_doc_ref || data[DOC_REF_PROP] || "";
  return { ...data, delivery_doc_ref: ref, [DOC_REF_PROP]: ref };
}).refine((data) => Boolean(data.delivery_doc_ref), {
  message: "Delivery document reference is required"
});

export const CreateStoreIssueVoucherSchema = z.object({
  dispatch_card_id: z.string().nullable().optional(),
  technician_id: z.string().min(1, "Technician ID is required"),
  requested_by: z.string().min(1, "Requested by is required"),
  purpose: z.string().min(1, "Purpose is required"),
  items: z.array(z.object({
    stock_item_id: z.string().min(1, "Stock item ID is required"),
    quantity: z.number().positive("Quantity must be positive")
  })).min(1, "At least one stock item must be issued")
});


// ── Subsystem 4: Fleet & Logistics Schemas ──────────────────────────────────

export const CreateVehicleSchema = z.object({
  plate_number: z.string().trim().min(1, "Plate number is required"),
  make: z.string().trim().min(1, "Make is required"),
  model: z.string().trim().min(1, "Model is required"),
  year: z.number().int().min(1990).default(2023),
  vehicle_type: listedOrOther("Vehicle type").default("4X4_FIELD_BAKKIE"),
  current_odometer_km: z.number().nonnegative().default(0),
  vid_certificate_number: z.string().trim().min(1, "VID certificate number is required"),
  vid_expiry_date: z.string().trim().min(1, "VID expiry date is required"),
  insurance_expiry_date: z.string().trim().min(1, "Insurance expiry date is required")
});

export const DispatchVehicleSchema = z.object({
  vehicle_id: z.string().min(1, "Vehicle ID is required"),
  dispatch_card_id: z.string().nullable().optional(),
  driver_id: z.string().min(1, "Driver ID is required"),
  driver_name: z.string().min(1, "Driver name is required"),
  destination: z.string().min(1, "Destination is required"),
  purpose: z.string().min(1, "Purpose is required"),
  departure_odometer_km: z.number().nonnegative("Departure odometer cannot be negative")
});

export const ReturnVehicleSchema = z.object({
  return_odometer_km: z.number().nonnegative("Return odometer cannot be negative"),
  return_notes: z.string().optional()
});

export const LogFuelSchema = z.object({
  vehicle_id: z.string().min(1, "Vehicle ID is required"),
  voucher_number: z.string().min(1, "Voucher number is required"),
  litres: z.number().positive("Litres must be positive"),
  cost_usd: z.number().nonnegative("Cost must be non-negative"),
  odometer_km: z.number().nonnegative("Odometer reading cannot be negative")
});

// ── Subsystem 5: Health, Safety & Environment (HSE) Schemas ─────────────────

export const PreDispatchPpeChecklistSchema = z.object({
  dispatch_card_id: z.string().min(1, "Dispatch card ID is required"),
  technician_id: z.string().min(1, "Technician ID is required"),
  technician_name: z.string().min(1, "Technician name is required"),
  site_location: z.string().min(1, "Site location is required"),
  hard_hat_pass: z.boolean(),
  metatarsal_boots_pass: z.boolean(),
  heavy_chemical_gloves_pass: z.boolean(),
  safety_glasses_pass: z.boolean(),
  high_vis_vest_pass: z.boolean(),
  respirator_mask_pass: z.boolean(),
  ear_protection_pass: z.boolean(),
  fall_arrest_harness_pass: z.boolean()
});

export const CreateToolboxTalkSchema = z.object({
  talk_date: z.string().min(1, "Talk date is required"),
  topic: z.string().min(1, "Topic is required"),
  site_location: z.string().min(1, "Site location is required"),
  attendees: z.array(z.object({
    technician_id: z.string().min(1),
    name: z.string().min(1),
    signature_present: z.boolean().default(true)
  })).min(1, "At least one attendee is required for a toolbox talk"),
  hazards_identified: z.string().min(1, "Hazards identified is required"),
  control_measures: z.string().min(1, "Control measures is required")
});

export const CreateIncidentReportSchema = z.object({
  incident_date: z.string().min(1, "Incident date is required"),
  site_location: z.string().min(1, "Site location is required"),
  severity: z.enum(["NEAR_MISS", "FIRST_AID", "LOST_TIME_INJURY", "FATALITY"]),
  description: z.string().min(1, "Description is required"),
  immediate_action_taken: z.string().min(1, "Immediate action taken is required"),
  root_cause: z.string().optional(),
  corrective_preventative_action: z.string().optional()
});

// B8: structured corrective action on an HSE incident. Tracking only --
// closure/sign-off authority is deliberately not modelled here pending an
// HSE ownership decision (see ORAC_B7_B8_B9_CLAUDE_RETURN_20261213.md).
export const CreateCorrectiveActionSchema = z.object({
  incident_id: z.string().min(1, "Incident ID is required"),
  responsible_person_id: z.string().min(1, "Responsible person is required"),
  due_date: z.string().min(1, "Due date is required"),
  action_required: z.string().min(1, "Action required is required")
});

export const RecordCorrectiveActionProgressSchema = z.object({
  note: z.string().min(1, "Note is required"),
  evidence_reference: z.string().optional(),
  status: z.enum(["Open", "In_Progress", "Completed_Pending_Verification"])
});

// ── Subsystem 6: HR Artisan Qualifications Vault & Mine Inductions ─────────

export const CreateArtisanQualificationSchema = z.object({
  technician_id: z.string().min(1, "Technician ID is required"),
  technician_name: z.string().min(1, "Technician name is required"),
  trade_discipline: listedOrOther("Trade"),
  qualification_type: listedOrOther("Qualification"),
  certificate_number: z.string().min(1, "Certificate number is required"),
  issuing_authority: z.string().min(1, "Issuing authority is required"),
  issue_date: z.string().min(1, "Issue date is required"),
  expiry_date: z.string().min(1, "Expiry date is required"),
  document_url: z.string().optional()
});

export const RecordMineInductionSchema = z.object({
  technician_id: z.string().min(1, "Technician ID is required"),
  technician_name: z.string().min(1, "Technician name is required"),
  // Written the same way as in VerifyArtisanDispatchGateSchema, so the site check compares like with like.
  mine_site: listedOrOther("Mine site"),
  induction_card_number: z.string().min(1, "Induction card number is required"),
  induction_date: z.string().min(1, "Induction date is required"),
  expiry_date: z.string().min(1, "Expiry date is required"),
  medical_fit_to_work_pass: z.boolean().default(true)
});

export const VerifyArtisanDispatchGateSchema = z.object({
  dispatch_card_id: z.string().min(1, "Dispatch card ID is required"),
  technician_id: z.string().min(1, "Technician ID is required"),
  mine_site: listedOrOther("Mine site"),
  dispatch_date: z.string().optional()
});

// ── Subsystem 10: Virtual Technical Surveys & AI Scope Extraction ──────────

export const BookVirtualSurveySchema = z.object({
  client_id: z.string().min(1, "Client ID is required"),
  client_name: z.string().min(1, "Client name is required"),
  equipment_tag_id: z.string().min(1, "Equipment tag ID is required"),
  equipment_tag_name: z.string().min(1, "Equipment tag name is required"),
  mine_site: z.string().min(1, "Mine site is required"),
  mine_site_id: z.string().trim().min(1).optional(),
  booking_source: z.literal("directory").optional(),
  scheduled_at: z.string().min(1, "Scheduled date and time is required"),
  duration_minutes: z.number().int().positive().default(60),
  host_specialist_id: z.string().min(1, "Host specialist ID is required"),
  host_specialist_name: z.string().min(1, "Host specialist name is required"),
  client_engineer_name: z.string().min(1, "Client engineer name is required"),
  client_engineer_email: z.string().optional()
});

export const ConvertBookingToSurveySchema = z.object({
  booking_id: z.string().trim().min(1, "Booking ID is required").optional(),
  client_id: z.string().trim().min(1, "Client ID is required"),
  client_name: z.string().trim().optional(),
  equipment_tag_id: z.string().trim().optional(),
  equipment_tag_name: z.string().trim().optional(),
  mine_site: z.string().trim().optional(),
  host_specialist_id: z.string().trim().min(1, "Host specialist ID is required"),
  host_specialist_name: z.string().trim().optional(),
  client_engineer_name: z.string().trim().optional(),
  client_engineer_email: z.string().optional(),
  duration_minutes: z.number().int().positive().default(60)
});

export const CompleteSurveyWithNotesSchema = z.object({
  wear_assessment_notes: z.string().trim().min(3, "Enter your survey notes"),
  wear_depth_mm: z.number().nonnegative("Wear depth cannot be negative").nullable().optional(),
  recommended_lining_spec: z.string().trim().min(1).nullable().optional(),
  mark_complete: z.boolean().default(true)
});

// ── Subsystems 8 & 11: Client Feedback, NPS & Universal QR Code Optical Engine ──

export const SubmitClientFeedbackSchema = z.object({
  dispatch_card_id: z.string().min(1, "Dispatch card ID is required"),
  client_id: z.string().min(1, "Client ID is required"),
  client_name: z.string().min(1, "Client name is required"),
  equipment_tag_id: z.string().optional(),
  rating_stars: z.number().int().min(1).max(5, "Rating must be between 1 and 5 stars"),
  nps_score: z.number().int().min(0).max(10, "NPS score must be between 0 and 10"),
  service_quality_score: z.number().int().min(1).max(5).optional(),
  safety_compliance_score: z.number().int().min(1).max(5).optional(),
  timeliness_score: z.number().int().min(1).max(5).optional(),
  comments: z.string().optional(),
  submitted_by_name: z.string().min(1, "Submitter name is required")
});

export const GenerateQrTokenSchema = z.object({
  token_type: z.enum(["EQUIPMENT_TAG", "WORKSHEET_SIGNOFF", "ARTISAN_BADGE", "WARRANTY_VERIFY"]),
  target_id: z.string().min(1, "Target ID is required"),
  metadata: z.record(z.any()).optional()
});

export const TriageFeedbackSchema = z.object({
  triage_status: z.enum(["PENDING_REVIEW", "RESOLVED"]),
  triage_notes: z.string().min(3, "Triage notes are required")
});

// ── Subsystems 12 & 13: Plant IoT Telemetry & Offline Sync Schemas ──────────

export const IngestTelemetrySchema = z.object({
  sensor_id: z.string().min(1, "Sensor ID is required"),
  equipment_tag_id: z.string().min(1, "Equipment tag ID is required"),
  equipment_tag_name: z.string().optional(),
  client_id: z.string().optional(),
  client_name: z.string().optional(),
  mine_site: z.string().optional(),
  timestamp: z.string().default(() => new Date().toISOString()),
  metrics: z.object({
    vibration_rms_mms: z.number().nonnegative("Vibration RMS must be non-negative"),
    bearing_temp_celsius: z.number().nonnegative("Bearing temperature must be non-negative"),
    casing_wear_depth_mm: z.number().nonnegative("Wear depth must be non-negative"),
    pump_flow_rate_m3h: z.number().optional()
  })
});

export const ResolveAlertSchema = z.object({
  resolution_notes: z.string().min(3, "Resolution notes are required"),
  action_taken: z.enum(["DISPATCH_INSPECTION", "SCHEDULE_RELINING", "FALSE_POSITIVE", "MAINTENANCE_LOGGED"]).default("SCHEDULE_RELINING")
});

export const BatchSyncSchema = z.object({
  client_device_id: z.string().min(1, "Client device ID is required"),
  mutations: z.array(z.object({
    client_mutation_id: z.string().min(1, "Mutation ID is required"),
    entity_type: z.enum(["timesheet", "inspection", "equipment_tag", "worksheet"]),
    entity_id: z.string().min(1, "Entity ID is required"),
    operation: z.enum(["INSERT", "UPDATE", "DELETE"]),
    client_timestamp: z.string().min(1, "Client timestamp is required"),
    payload: z.record(z.any())
  })).min(1, "At least one mutation is required in sync batch")
});

export const ResolveConflictSchema = z.object({
  resolution_strategy: z.enum(["ACCEPT_CLIENT", "KEEP_SERVER", "MERGE_MANUAL"]),
  merged_payload: z.record(z.any()).optional(),
  resolution_notes: z.string().min(3, "Resolution notes are required")
});

