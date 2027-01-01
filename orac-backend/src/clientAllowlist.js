/**
 * Client Viewer Allowlist Registry (Lane 7 Specification: Construct, Never Strip)
 *
 * External mining and industrial clients (Client Viewer role) must never receive raw database
 * records or internal business data. Responses for Client Viewers are constructed strictly by
 * selecting explicitly approved customer-facing keys into a new projection object.
 *
 * Forbidden content (strictly blocked):
 * - Worker identity, technician national IDs, artisan hourly pay rates
 * - Internal company costs, markups, margins, or labour buy rates
 * - Internal staff comments, void reasons, or staff-only queues
 * - Internal bank credentials or GL cost-center codes
 */

export const CLIENT_FORBIDDEN_KEYS = new Set([
  "unit_cost_cents",
  "cost_type",
  "margin_percent",
  "buy_rate",
  "supplier_id",
  "technician_id",
  "technician_ids",
  "assigned_technician_id",
  "assigned_technician_ids",
  "hourly_rate",
  "internal_cost",
  "margin",
  "labor_cost",
  "material_cost",
  "equipment_cost",
  "internal_notes",
  "staff_notes",
  "markup",
  "artisan_rate",
  "technician_rate",
  "pay_rate",
  "price_source",
  "item_source_type",
  "item_source_id",
  "rate_book_code",
  "rate_book_version_number"
]);

export function redactClientForbiddenFields(value) {
  if (Array.isArray(value)) return value.map((item) => redactClientForbiddenFields(item));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !CLIENT_FORBIDDEN_KEYS.has(key))
      .map(([key, entry]) => [key, redactClientForbiddenFields(entry)])
  );
}

export function shapeQuoteForClient(doc) {
  if (!doc) return null;
  const { quote, client, lines, equipment, company_profile } = doc;
  return {
    quote: quote ? {
      id: quote.id,
      quote_number: quote.quote_number,
      revision_number: quote.revision_number ?? quote.version ?? 0,
      client_id: quote.client_id,
      status: quote.status,
      commercial_acceptance_status: quote.commercial_acceptance_status || null,
      created_at: quote.created_at,
      sent_at: quote.sent_at || null,
      valid_until: quote.valid_until || null,
      discount_percent: quote.discount_percent ?? 0,
      total_amount: quote.total_amount,
      currency: quote.currency || "USD",
      scope_of_work: quote.scope_of_work || null
    } : null,
    client: client ? {
      id: client.id,
      name: client.name,
      account_code: client.account_code || client.customer_code || null,
      contact_person: client.contact_person || null,
      email: client.email || null
    } : null,
    lines: (lines || []).map((l) => ({
      item_code: l.item_code || null,
      description: l.description,
      quantity: l.quantity,
      unit_of_measure: l.unit_of_measure || null,
      total_price: l.total_price || l.amount || null
    })),
    equipment: equipment ? {
      tag: equipment.tag || null,
      description: equipment.description || null
    } : null,
    company_profile: company_profile ? {
      company_name: company_profile.company_name,
      physical_address: company_profile.physical_address || null,
      email: company_profile.email || null,
      phone: company_profile.phone || null
    } : null
  };
}

export function shapeWorksheetForClient(doc) {
  if (!doc) return null;
  const { worksheet, client, job, company_profile } = doc;
  return {
    worksheet: worksheet ? {
      id: worksheet.id,
      dispatch_card_id: worksheet.dispatch_card_id,
      work_date: worksheet.work_date,
      status: worksheet.status,
      hours: worksheet.hours,
      work_description: worksheet.work_description || null
    } : null,
    client: client ? {
      id: client.id,
      name: client.name
    } : null,
    dispatch: job ? {
      id: job.id,
      dispatch_number: job.dispatch_number,
      scheduled_start: job.scheduled_start || null,
      scheduled_end: job.scheduled_end || null
    } : null,
    company_profile: company_profile ? {
      company_name: company_profile.company_name
    } : null
  };
}

export function shapeInvoiceForClient(doc) {
  if (!doc) return null;
  const { invoice, quote, client, po, lines, verifiedDeliveries, company_profile } = doc;
  return {
    invoice: invoice ? {
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      quotation_id: invoice.quotation_id,
      dispatch_card_id: invoice.dispatch_card_id,
      status: invoice.status,
      invoice_date: invoice.invoice_date || invoice.issued_at || invoice.created_at || invoice.generated_at,
      due_date: invoice.due_date || null,
      total_amount: invoice.total_amount ?? (Number.isInteger(invoice.grand_total_cents) ? invoice.grand_total_cents / 100 : null),
      currency: invoice.currency || quote?.currency || "USD"
    } : null,
    quote: quote ? {
      id: quote.id,
      quote_number: quote.quote_number
    } : null,
    client: client ? {
      id: client.id,
      name: client.name
    } : null,
    po: po ? {
      id: po.id,
      po_reference: po.po_reference
    } : null,
    lines: Array.isArray(lines) ? lines.map((l) => ({
      id: l.id,
      quote_line_id: l.quote_line_id || null,
      po_line_number: l.po_line_number || null,
      delivery_id: l.delivery_id || null,
      delivery_number: l.delivery_number || null,
      proof_of_delivery_ref: l.proof_of_delivery_ref || null,
      description: l.description || "",
      unit_of_measure: l.unit_of_measure || "each",
      quantity: l.quantity,
      unit_price: l.unit_price ?? (Number.isInteger(l.unit_price_cents) ? l.unit_price_cents / 100 : null),
      line_total: l.line_total ?? (Number.isInteger(l.line_total_cents) ? l.line_total_cents / 100 : null)
    })) : [],
    verified_deliveries: Array.isArray(verifiedDeliveries) ? verifiedDeliveries.map((d) => ({
      id: d.id,
      delivery_number: d.delivery_number || d.id,
      proof_of_delivery_ref: d.proof_of_delivery_ref || d.pod_id || null,
      proof_attachment: d.proof_attachment ? {
        id: d.proof_attachment.id,
        filename: d.proof_attachment.filename,
        mime_type: d.proof_attachment.mime_type,
        size_bytes: d.proof_attachment.size_bytes,
        sha256: d.proof_attachment.sha256,
        download_path: d.proof_attachment.download_path
      } : null,
      verified_at: d.verified_at || null
    })) : [],
    company_profile: company_profile ? {
      company_name: company_profile.company_name,
      physical_address: company_profile.physical_address || null
    } : null
  };
}

export function shapePoForClient(doc) {
  if (!doc) return null;
  const { po, quote, client, company_profile } = doc;
  return {
    po: po ? {
      id: po.id,
      po_reference: po.po_reference,
      quotation_id: po.quotation_id,
      status: po.status,
      po_amount: po.po_amount,
      verified_at: po.verified_at || null
    } : null,
    quote: quote ? {
      id: quote.id,
      quote_number: quote.quote_number
    } : null,
    client: client ? {
      id: client.id,
      name: client.name
    } : null,
    company_profile: company_profile ? {
      company_name: company_profile.company_name
    } : null
  };
}

export function shapeDocumentForClient(type, doc) {
  switch (type) {
    case "quote":
      return shapeQuoteForClient(doc);
    case "worksheet":
      return shapeWorksheetForClient(doc);
    case "invoice":
      return shapeInvoiceForClient(doc);
    case "po":
      return shapePoForClient(doc);
    default:
      return null;
  }
}
