import { z } from "zod";

// Timesheet (v2) create/update schemas. They EXTEND the legacy worksheet body
// (activity, hours, materials_used, outcomes ...) so older callers still work.
// A v2 body supplies hours_breakdown; `hours` is then derived by the server and
// a supplied `hours` that disagrees is refused. There is deliberately no rate,
// amount or cost field anywhere: unknown keys are rejected, not dropped.

const Hour = z.union([z.number(), z.literal("X"), z.literal("x"), z.null()]);
const Breakdown = z.object({ normal: Hour.optional(), ot_15: Hour.optional(), ot_20: Hour.optional() }).strict();
const Material = z.object({
  description: z.string().trim().min(1, "Material description is required").max(200),
  quantity: z.number().positive("Material quantity must be greater than zero").max(100000),
  unit: z.string().trim().max(30).optional()
}).strict();
const EmployeeSignoff = z.object({
  name: z.string().trim().max(120).optional(),
  date: z.string().max(10).optional(),
  method: z.enum(["on_device", "paper_scan"]).optional(),
  attest: z.boolean().optional()
}).strict();

// Sales Desk paper entry. capture_method and who entered it are server-stamped, so they are NOT accepted here.
const PaperEntryFields = {
  source: z.literal("paper_entry").optional(),
  client_paper_reference: z.string().trim().max(200).optional(),
  signatory_name_on_paper: z.string().trim().max(120).optional(),
  scan_reference: z.string().trim().max(500).optional(),
  scan_hash: z.string().trim().max(200).optional(),
  paper_file_id: z.string().trim().min(1).max(100).optional()
};
const PAPER_KEYS = ["client_paper_reference", "signatory_name_on_paper", "scan_reference", "scan_hash"];

const shared = {
  activity: z.string().trim().min(1, "Work description is required").max(2000),
  hours_breakdown: Breakdown.optional(),
  hours: z.number().positive("Hours must be greater than zero").optional(),
  start_time: z.string().max(5).optional(),
  end_time: z.string().max(5).optional(),
  technician_id: z.string().optional(),
  quote_line_id: z.string().optional(),
  work_date: z.string().optional(),
  worker_type: z.enum(["technician", "contractor"]).optional(),
  worker_name: z.string().trim().max(120).optional(),
  worker_category: z.string().trim().max(80).optional(),
  tools_used: z.string().max(1000).optional(),
  materials_used: z.array(Material).max(40, "A Timesheet cannot list more than 40 materials").optional(),
  outcomes: z.string().max(2000).optional(),
  challenges: z.string().max(2000).optional(),
  // Names of files kept elsewhere. A picture sent here would skip the file checks, so it is refused.
  evidence_files: z.array(z.string().max(500).refine((name) => !/^\s*data:/i.test(name), "Attach the photo as the signed paper copy.")).optional(),
  signatures: z.object({ employee: EmployeeSignoff.optional() }).strict().optional(),
  signed_copy_image: z.string().optional(),
  client_request_id: z.string().min(8, "Submission reference is too short").max(100, "Submission reference is too long").optional(),
  captured_offline_at: z.string().max(40).optional(),
  submit: z.boolean().optional(),
  attendance_evidence_ids: z.array(z.string().trim().min(1).max(100)).max(20, "At most 20 attendance events may be linked").optional(),
  ...PaperEntryFields
};

const needHours = (v) => v.hours_breakdown !== undefined || v.hours !== undefined;
const paperConsistent = (v) => (v.source === "paper_entry"
  ? Boolean(v.client_paper_reference) && Boolean(v.signatory_name_on_paper)
  : PAPER_KEYS.every((k) => !v[k]));
export const CreateTimesheetSchemaV2 = z.object(shared).strict()
  .refine(needHours, { message: "Normal, 1.5 and 2.0 hours are required.", path: ["hours_breakdown"] })
  .refine(paperConsistent, { message: "A paper entry needs source paper_entry with client_paper_reference and signatory_name_on_paper; paper details cannot be sent without it.", path: ["source"] });
export const UpdateTimesheetSchemaV2 = z.object(shared).partial().strict();

// One signed sheet with many rows. The paper details are given once; each row keeps its own worker, Job Card, date
// and hours. Without the signed file the rows can only be saved as drafts.
const MAX_SHEET_ROWS = 250;
const PaperSheetRow = z.object({
  dispatch_card_id: z.string().min(1, "Choose the Job Card"),
  work_date: z.string().min(1, "Enter the work date"),
  technician_id: z.string().min(1).optional(),
  worker_name: shared.worker_name,
  worker_category: shared.worker_category,
  activity: shared.activity,
  hours_breakdown: Breakdown,
  start_time: shared.start_time,
  end_time: shared.end_time,
  quote_line_id: shared.quote_line_id
}).strict();
export const PaperSheetSchema = z.object({
  client_request_id: z.string().min(8, "Submission reference is too short").max(80, "Submission reference is too long"),
  client_paper_reference: z.string().trim().min(1, "Enter the paper reference").max(200),
  signatory_name_on_paper: z.string().trim().min(1, "Enter who signed the paper for the client").max(120),
  paper_file_id: PaperEntryFields.paper_file_id,
  submit: z.boolean().optional(),
  // The client supervisor's signature on the paper is the client's approval (agreed rule). Needs the stored sheet.
  confirm_client_signature: z.boolean().optional(),
  rows: z.array(PaperSheetRow).min(1, "Enter the hours for at least one worker").max(MAX_SHEET_ROWS, `Enter at most ${MAX_SHEET_ROWS} rows at a time`)
}).strict();
export const SendPaperDraftsSchema = z.object({
  ids: z.array(z.string().min(1).max(100)).min(1, "Choose at least one draft").max(MAX_SHEET_ROWS, `Send at most ${MAX_SHEET_ROWS} drafts at a time`),
  paper_file_id: PaperEntryFields.paper_file_id,
  confirm_client_signature: z.boolean().optional()
}).strict();
export const MatchTechnicianIdsSchema = z.object({ ids: z.array(z.string().trim().min(1).max(60)).min(1).max(500, "Check at most 500 workers at a time") }).strict();
export const UploadPaperFileSchema = z.object({
  dispatch_card_id: z.string().min(1, "Choose the Job Card first"),
  filename: z.string().max(200).optional(),
  content: z.string().min(1, "Attach a photo or a PDF of the signed paper.")
}).strict();
