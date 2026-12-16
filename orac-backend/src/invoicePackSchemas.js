import { z } from "zod";

// Request shapes for the client invoice pack, the amended PO and the recorded Pastel invoice. All strict.
const RequestId = z.string().min(8, "Submission reference is too short").max(100, "Submission reference is too long");
const Money = z.number().min(0, "Enter an amount of zero or more").max(100000000);
const File = z.string().min(1);

export const SendInvoicePackSchema = z.object({
  client_request_id: RequestId,
  selected_job_ids: z.array(z.string().trim().min(1).max(100)).min(1).max(20).optional(),
  note: z.string().trim().max(1000).optional(),
  signed_paper_authorisation: z.boolean().optional()
}).strict().refine((value) => !value.selected_job_ids || new Set(value.selected_job_ids).size === value.selected_job_ids.length, {
  message: "A Job Card can appear only once in one invoice pack.", path: ["selected_job_ids"]
});

export const RecordPackSentSchema = z.object({ sent_reference: z.string().trim().min(3, "Enter the reference for the message sent to the client").max(200) }).strict();

export const SendInvoicePackEmailSchema = z.object({
  recipient_email: z.string().trim().email().max(254).toLowerCase(),
  idempotency_key: RequestId,
  resend_of: z.string().min(1).max(100).optional(),
  resend_reason: z.string().trim().min(10).max(500).optional()
}).strict().refine(value => Boolean(value.resend_of) === Boolean(value.resend_reason), { message: "A recovery reference and reason must be supplied together.", path: ["resend_reason"] });

export const RecoverInvoicePackEmailSchema = z.object({
  evidence_id: z.string().min(1).max(100),
  outcome: z.enum(["receipt_confirmed", "provider_not_accepted"]),
  note: z.string().trim().min(10).max(500)
}).strict();

export const DecideInvoicePackSchema = z.object({
  decision: z.enum(["accept", "return"]),
  signer_name: z.string().trim().min(1, "Enter your full name").max(120),
  signer_role: z.string().trim().min(1, "Enter your role").max(120),
  comment: z.string().trim().max(1000).optional()
}).strict().refine((value) => value.decision === "accept" || Boolean(value.comment), { message: "Say what needs correcting.", path: ["comment"] });

export const RecordClientReplySchema = z.object({
  decision: z.enum(["accept", "return"]),
  signer_name: z.string().trim().min(1).max(120),
  signer_role: z.string().trim().min(1).max(120),
  reply_reference: z.string().trim().min(3, "Enter the client email reference").max(200),
  invoice_number: z.string().trim().min(1).max(60),
  sender_email: z.string().trim().max(254).email().toLowerCase(),
  checked_sender: z.literal(true),
  comment: z.string().trim().max(1000).optional(),
  document_content: z.string().min(1, "Attach the client reply or a scan of it"),
  filename: z.string().max(200).optional()
}).strict().refine(value => value.decision !== "return" || Boolean(value.comment), { message: "Say what needs correcting.", path: ["comment"] });

export const RecordPastelInvoiceSchema = z.object({
  invoice_number: z.string().trim().min(1, "Enter the Pastel invoice number").max(60),
  invoice_date: z.string().date("Enter the invoice date"),
  due_date: z.string().date("Enter a valid due date").optional(),
  currency: z.string().trim().length(3, "Use the three-letter currency code").transform((value) => value.toUpperCase()),
  net_amount: Money, tax_amount: Money,
  total_amount: Money.refine((value) => value > 0, "The invoice total must be more than zero"),
  file_content: File.optional(),
  filename: z.string().max(200).optional()
}).strict();

export const ClientPoAmendmentSchema = z.object({
  po_reference: z.string().trim().min(1, "Enter the PO reference").max(100),
  new_amount: z.number().positive("The amended amount must be more than zero").max(100000000),
  received_on: z.string().date("Enter the date the client sent it"),
  reason: z.string().trim().min(3, "Say what the client changed").max(500),
  document_content: z.string().min(1, "Attach the client's amended PO"),
  filename: z.string().max(200).optional()
}).strict();

export const DecidePoAmendmentSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  note: z.string().trim().max(500).optional()
}).strict();
