import { CONTROLLED_NOTE, companyBlockFromProfile, publicUserSummary } from "./wave2Documents.js";
import { formatMoneyCurrency, humanizeTimestamp } from "./pdfGenerator.js";
import { formatBusinessDate } from "./businessTimezone.js";
import { scanFleetCompliance } from "./modules/fleet/services/fleetComplianceService.js";
import { DOCUMENT_TYPES, checkComplianceStatus, getDocumentsForArtisan } from "./services/artisanDocumentService.js";
import { calculateExpiryCategory } from "./services/expiryWatcherService.js";

function companyOf(db) {
  return companyBlockFromProfile(db?.company_profile);
}

function fieldValue(val, fallback = "Not recorded") {
  return val !== undefined && val !== null && String(val).trim() !== "" ? String(val) : fallback;
}

function boolLabel(val, trueLabel = "PASS", falseLabel = "FAIL") {
  return val ? trueLabel : falseLabel;
}

function statusPillTone(status) {
  const s = String(status || "").toUpperCase();
  if (["APPROVED", "COMPLETED", "PASSED", "SIGNED_OFF", "VERIFIED", "PASS", "VALID", "CLOSED", "PO_CREATED"].includes(s)) {
    return "success";
  }
  if (["REJECTED", "CANCELLED", "FAILED", "FAILED_BLOCKED", "FAIL", "EXPIRED", "NON_COMPLIANT", "CRITICAL", "HIGH"].includes(s)) {
    return "danger";
  }
  if (["CONDITIONAL", "EXPIRING_SOON", "IN_PROGRESS", "SUBMITTED", "ACTIVE", "PENDING", "OPEN", "MEDIUM"].includes(s)) {
    return "warning";
  }
  return "neutral";
}

function buildControlledModel({
  company,
  documentType,
  documentTitle,
  documentNumber,
  issueTimestamp,
  statusLabel,
  watermark,
  summaryCards = [],
  metaPairs = [],
  sections = [],
  footerNote = CONTROLLED_NOTE
}) {
  return {
    documentType,
    documentTitle,
    documentNumber,
    issueTimestamp: issueTimestamp || new Date().toISOString(),
    statusLabel,
    statusTone: statusPillTone(statusLabel),
    watermark: watermark || null,
    company,
    summaryCards,
    metaPairs,
    sections,
    footerNote
  };
}

// ===========================================================================
// Domain 1: Procurement & Stores (D38, D40, D41, D42)
// ===========================================================================

export function buildPurchaseRequisitionData(db, id) {
  const pr = (db.procurement_requests || []).find((item) => item.id === id);
  if (!pr) return null;

  const requester = publicUserSummary(db, pr.requested_by);
  const approver = pr.approval?.decided_by ? publicUserSummary(db, pr.approval.decided_by) : null;
  const linkedPo = pr.supplier_po_id
    ? (db.supplier_pos || []).find((p) => p.id === pr.supplier_po_id)
    : (db.supplier_pos || []).find((p) => p.procurement_request_id === pr.id);

  return {
    document_type: "purchase_requisition",
    id: pr.id,
    pr_number: pr.pr_number || pr.id,
    department: pr.department || "Operations",
    priority: pr.priority || "NORMAL",
    required_by_date: pr.required_by_date || null,
    status: pr.status || "PENDING",
    currency: pr.currency || "USD",
    total_estimated_amount: Number(pr.total_estimated_amount || 0),
    justification: pr.justification || "",
    requested_by: requester || { id: pr.requested_by || null, name: pr.requested_by_name || "Staff", role: null },
    approval: pr.approval
      ? {
          action: pr.approval.action || null,
          decided_by_name: approver?.name || pr.approval.decided_by_name || pr.approval.decided_by || null,
          decided_at: pr.approval.decided_at || null,
          comments: pr.approval.comments || null
        }
      : null,
    linked_po_number: linkedPo?.po_number || pr.supplier_po_id || null,
    items: (pr.items || []).map((item, idx) => ({
      line: idx + 1,
      item_code: item.item_code || "SKU",
      description: item.description || "Item",
      quantity: Number(item.quantity || 0),
      unit_of_measure: item.unit_of_measure || "EA",
      estimated_unit_cost: Number(item.estimated_unit_cost || 0),
      total_estimated: Number(item.total_estimated ?? Number(item.quantity || 0) * Number(item.estimated_unit_cost || 0))
    })),
    created_at: pr.created_at || null,
    company: companyOf(db)
  };
}

export function buildPurchaseRequisitionPdfModel(data) {
  const cur = data.currency || "USD";
  const status = String(data.status || "PENDING").toUpperCase();
  const watermark = status === "REJECTED"
    ? "REJECTED"
    : ["APPROVED", "PO_CREATED"].includes(status)
      ? null
      : "PENDING APPROVAL";

  const sections = [
    {
      title: "Justification & Governance",
      type: "kv",
      rows: [
        ["Department", fieldValue(data.department)],
        ["Priority", fieldValue(data.priority)],
        ["Required By Date", fieldValue(data.required_by_date)],
        ["Requested By", fieldValue(data.requested_by?.name)],
        ["Justification", fieldValue(data.justification)],
        ["Linked Supplier PO", fieldValue(data.linked_po_number, "Not yet converted")]
      ]
    },
    {
      title: "Requested Line Items",
      type: "table",
      headers: ["#", "Item Code", "Description", "Qty", "UoM", "Est. Unit Cost", "Est. Total"],
      alignments: ["right", "left", "left", "right", "left", "right", "right"],
      rows: data.items.map((item) => [
        String(item.line),
        item.item_code,
        item.description,
        String(item.quantity),
        item.unit_of_measure,
        formatMoneyCurrency(item.estimated_unit_cost, cur),
        formatMoneyCurrency(item.total_estimated, cur)
      ])
    }
  ];

  if (data.approval) {
    sections.push({
      title: "Approval Decision",
      type: "kv",
      rows: [
        ["Decision", fieldValue(data.approval.action)],
        ["Decided By", fieldValue(data.approval.decided_by_name)],
        ["Decided At", data.approval.decided_at ? humanizeTimestamp(data.approval.decided_at) : "Not recorded"],
        ["Comments", fieldValue(data.approval.comments, "None")]
      ]
    });
  }

  return buildControlledModel({
    company: data.company,
    documentType: "PURCHASE REQUISITION",
    documentTitle: `Purchase Requisition — ${data.pr_number}`,
    documentNumber: data.pr_number,
    issueTimestamp: data.created_at,
    statusLabel: status,
    watermark,
    summaryCards: [
      { label: "Total Est. Value", value: formatMoneyCurrency(data.total_estimated_amount, cur) },
      { label: "Department", value: data.department },
      { label: "Priority", value: String(data.priority) },
      { label: "Line Items", value: String(data.items.length) }
    ],
    metaPairs: [
      ["Requisition No.", data.pr_number],
      ["Requester", data.requested_by?.name || "Not recorded"],
      ["Currency", cur],
      ["Required By", fieldValue(data.required_by_date)]
    ],
    sections
  });
}

export function buildSupplierPoData(db, id) {
  const po = (db.supplier_pos || []).find((item) => item.id === id);
  if (!po) return null;

  const supplier = (db.suppliers || []).find((s) => s.id === po.supplier_id) || null;
  const creator = publicUserSummary(db, po.created_by);
  const pr = po.procurement_request_id
    ? (db.procurement_requests || []).find((r) => r.id === po.procurement_request_id)
    : null;

  return {
    document_type: "supplier_po",
    id: po.id,
    po_number: po.po_number || po.id,
    procurement_request_id: po.procurement_request_id || null,
    pr_number: pr?.pr_number || null,
    supplier: {
      id: po.supplier_id || null,
      name: supplier?.name || po.supplier_name || "Supplier",
      contact_person: supplier?.contact_person || null,
      email: supplier?.email || null,
      phone: supplier?.phone || null,
      address: supplier?.address || null
    },
    currency: po.currency || "USD",
    payment_terms: po.payment_terms || "Net 30",
    expected_delivery_date: po.expected_delivery_date || null,
    status: po.status || "ISSUED",
    subtotal: Number(po.subtotal || 0),
    tax_total: Number(po.tax_total || 0),
    total_amount: Number(po.total_amount || 0),
    created_by: creator || { id: po.created_by || null, name: "Procurement", role: null },
    items: (po.items || []).map((item, idx) => ({
      line: idx + 1,
      item_code: item.item_code || "SKU",
      description: item.description || "Item",
      quantity: Number(item.quantity || 0),
      unit_of_measure: item.unit_of_measure || "EA",
      unit_price: Number(item.unit_price || 0),
      tax_rate: Number(item.tax_rate || 0),
      total_price: Number(item.total_price ?? Number(item.quantity || 0) * Number(item.unit_price || 0))
    })),
    created_at: po.created_at || null,
    company: companyOf(db)
  };
}

export function buildSupplierPoPdfModel(data) {
  const cur = data.currency || "USD";
  const status = String(data.status || "ISSUED").toUpperCase();
  const watermark = status === "DRAFT"
    ? "DRAFT"
    : status === "CANCELLED"
      ? "CANCELLED"
      : null;

  const sections = [
    {
      title: "Supplier & Order Terms",
      type: "kv",
      rows: [
        ["Supplier Name", fieldValue(data.supplier?.name)],
        ["Supplier Contact", fieldValue(data.supplier?.contact_person, "Not recorded")],
        ["Supplier Address", fieldValue(data.supplier?.address, "Not recorded")],
        ["Linked Requisition", fieldValue(data.pr_number || data.procurement_request_id, "Direct PO")],
        ["Payment Terms", fieldValue(data.payment_terms)],
        ["Expected Delivery Date", fieldValue(data.expected_delivery_date)],
        ["Prepared By", fieldValue(data.created_by?.name)]
      ]
    },
    {
      title: "Order Line Items",
      type: "table",
      headers: ["#", "Item Code", "Description", "Qty", "UoM", "Unit Price", "VAT %", "Line Total"],
      alignments: ["right", "left", "left", "right", "left", "right", "right", "right"],
      rows: data.items.map((item) => [
        String(item.line),
        item.item_code,
        item.description,
        String(item.quantity),
        item.unit_of_measure,
        formatMoneyCurrency(item.unit_price, cur),
        `${item.tax_rate}%`,
        formatMoneyCurrency(item.total_price, cur)
      ])
    },
    {
      title: "Financial Summary",
      type: "kv",
      rows: [
        ["Subtotal", formatMoneyCurrency(data.subtotal, cur)],
        ["Tax Total", formatMoneyCurrency(data.tax_total, cur)],
        ["Grand Total", formatMoneyCurrency(data.total_amount, cur)]
      ]
    }
  ];

  return buildControlledModel({
    company: data.company,
    documentType: "SUPPLIER PURCHASE ORDER",
    documentTitle: `Supplier Purchase Order — ${data.po_number}`,
    documentNumber: data.po_number,
    issueTimestamp: data.created_at,
    statusLabel: status,
    watermark,
    summaryCards: [
      { label: "Total Order Value", value: formatMoneyCurrency(data.total_amount, cur) },
      { label: "Supplier", value: data.supplier?.name || "Supplier" },
      { label: "Payment Terms", value: data.payment_terms },
      { label: "Expected Delivery", value: fieldValue(data.expected_delivery_date) }
    ],
    metaPairs: [
      ["Supplier PO No.", data.po_number],
      ["Linked PR", fieldValue(data.pr_number, "N/A")],
      ["Prepared By", fieldValue(data.created_by?.name)],
      ["Currency", cur]
    ],
    sections
  });
}

export function buildGoodsReceivedNoteData(db, id) {
  const grn = (db.goods_received_notes || []).find((item) => item.id === id);
  if (!grn) return null;

  const receiver = publicUserSummary(db, grn.received_by);
  const items = (grn.items || []).map((item, idx) => ({
    line: idx + 1,
    item_code: item.item_code || "SKU",
    description: item.description || "Item",
    received_quantity: Number(item.received_quantity || 0),
    rejected_quantity: Number(item.rejected_quantity || 0),
    rejection_reason: item.rejection_reason || null,
    quantity_before: item.quantity_before ?? null,
    quantity_after: item.quantity_after ?? null
  }));
  const hasRejections = items.some((i) => i.rejected_quantity > 0);

  return {
    document_type: "goods_received_note",
    id: grn.id,
    grn_number: grn.grn_number || grn.id,
    supplier_po_id: grn.supplier_po_id || null,
    po_number: grn.po_number || "Not recorded",
    supplier_id: grn.supplier_id || null,
    supplier_name: grn.supplier_name || "Supplier",
    delivery_note_ref: grn.delivery_note_ref || "Not recorded",
    received_date: grn.received_date || grn.created_at || null,
    received_by: receiver || { id: grn.received_by || null, name: grn.received_by_name || "Stores" },
    status: hasRejections ? "PARTIAL_WITH_REJECTIONS" : "RECEIVED_COMPLETE",
    total_received: items.reduce((sum, i) => sum + i.received_quantity, 0),
    total_rejected: items.reduce((sum, i) => sum + i.rejected_quantity, 0),
    items,
    created_at: grn.created_at || null,
    company: companyOf(db)
  };
}

export function buildGoodsReceivedNotePdfModel(data) {
  const watermark = data.total_rejected > 0 ? "WITH REJECTIONS" : null;
  const sections = [
    {
      title: "Receipt Header",
      type: "kv",
      rows: [
        ["Supplier", fieldValue(data.supplier_name)],
        ["Supplier PO Number", fieldValue(data.po_number)],
        ["Supplier Delivery Note", fieldValue(data.delivery_note_ref)],
        ["Received Date", data.received_date ? humanizeTimestamp(data.received_date) : "Not recorded"],
        ["Received By", fieldValue(data.received_by?.name)]
      ]
    },
    {
      title: "Goods Inspection & Stock Movement",
      type: "table",
      headers: ["#", "Item Code", "Description", "Received", "Rejected", "Stock Before -> After", "Rejection Reason"],
      alignments: ["right", "left", "left", "right", "right", "center", "left"],
      rows: data.items.map((item) => [
        String(item.line),
        item.item_code,
        item.description,
        String(item.received_quantity),
        String(item.rejected_quantity),
        item.quantity_before !== null && item.quantity_after !== null
          ? `${item.quantity_before} -> ${item.quantity_after}`
          : "N/A",
        fieldValue(item.rejection_reason, "-")
      ])
    }
  ];

  return buildControlledModel({
    company: data.company,
    documentType: "GOODS RECEIVED NOTE",
    documentTitle: `Goods Received Note — ${data.grn_number}`,
    documentNumber: data.grn_number,
    issueTimestamp: data.created_at,
    statusLabel: data.status,
    watermark,
    summaryCards: [
      { label: "Total Received Qty", value: String(data.total_received) },
      { label: "Total Rejected Qty", value: String(data.total_rejected) },
      { label: "Supplier PO", value: data.po_number },
      { label: "Delivery Ref", value: data.delivery_note_ref }
    ],
    metaPairs: [
      ["GRN Number", data.grn_number],
      ["Supplier", data.supplier_name],
      ["Received By", fieldValue(data.received_by?.name)],
      ["Line Count", String(data.items.length)]
    ],
    sections
  });
}

export function buildStoreIssueVoucherData(db, id, { includeValuation = true } = {}) {
  const siv = (db.store_issue_vouchers || []).find((item) => item.id === id);
  if (!siv) return null;

  const issuer = publicUserSummary(db, siv.issued_by);
  const recipient = publicUserSummary(db, siv.technician_id || siv.requested_by);
  const dispatch = siv.dispatch_card_id
    ? (db.dispatch_cards || []).find((d) => d.id === siv.dispatch_card_id)
    : null;

  const items = (siv.items || []).map((item, idx) => {
    const qty = Number(item.quantity_issued || 0);
    const unitCost = includeValuation ? Number(item.unit_cost || 0) : null;
    const lineTotal = includeValuation
      ? Number(item.line_total_cost ?? qty * Number(item.unit_cost || 0))
      : null;
    return {
      line: idx + 1,
      item_code: item.item_code || "SKU",
      item_name: item.item_name || item.description || "Stock Item",
      quantity_issued: qty,
      quantity_before: item.quantity_before ?? null,
      quantity_after: item.quantity_after ?? null,
      ...(includeValuation ? { unit_cost: unitCost, line_total_cost: lineTotal } : {})
    };
  });

  const totalIssueValue = includeValuation
    ? items.reduce((sum, i) => sum + Number(i.line_total_cost || 0), 0)
    : null;

  return {
    document_type: "store_issue_voucher",
    id: siv.id,
    siv_number: siv.siv_number || siv.id,
    dispatch_card_id: siv.dispatch_card_id || null,
    dispatch_number: dispatch?.dispatch_number || siv.dispatch_card_id || "Direct Issue",
    technician_id: siv.technician_id || null,
    requested_by: siv.requested_by || null,
    recipient: recipient || { id: siv.technician_id || siv.requested_by || null, name: "Assigned Technician", role: null },
    issued_by: issuer || { id: siv.issued_by || null, name: siv.issued_by_name || "Stores" },
    purpose: siv.purpose || "Field Service / Stores Issue",
    include_valuation: Boolean(includeValuation),
    total_quantity_issued: items.reduce((sum, i) => sum + i.quantity_issued, 0),
    ...(includeValuation ? { total_issue_value: totalIssueValue } : {}),
    items,
    created_at: siv.created_at || null,
    company: companyOf(db)
  };
}

export function buildStoreIssueVoucherPdfModel(data) {
  const headers = data.include_valuation
    ? ["#", "Item Code", "Description", "Qty Issued", "Stock Before -> After", "Unit Cost", "Line Total"]
    : ["#", "Item Code", "Description", "Qty Issued", "Stock Before -> After"];
  const alignments = data.include_valuation
    ? ["right", "left", "left", "right", "center", "right", "right"]
    : ["right", "left", "left", "right", "center"];

  const rows = data.items.map((item) => {
    const stockDelta = item.quantity_before !== null && item.quantity_after !== null
      ? `${item.quantity_before} -> ${item.quantity_after}`
      : "N/A";
    return data.include_valuation
      ? [
          String(item.line),
          item.item_code,
          item.item_name,
          String(item.quantity_issued),
          stockDelta,
          formatMoneyCurrency(item.unit_cost, "USD"),
          formatMoneyCurrency(item.line_total_cost, "USD")
        ]
      : [
          String(item.line),
          item.item_code,
          item.item_name,
          String(item.quantity_issued),
          stockDelta
        ];
  });

  const summaryCards = [
    { label: "Dispatch / Job Ref", value: data.dispatch_number },
    { label: "Total Units Issued", value: String(data.total_quantity_issued) },
    { label: "Issued To", value: data.recipient?.name || "Technician" },
    data.include_valuation
      ? { label: "Issue Valuation", value: formatMoneyCurrency(data.total_issue_value, "USD") }
      : { label: "Line Items", value: String(data.items.length) }
  ];

  return buildControlledModel({
    company: data.company,
    documentType: "STORE ISSUE VOUCHER",
    documentTitle: `Store Issue Voucher — ${data.siv_number}`,
    documentNumber: data.siv_number,
    issueTimestamp: data.created_at,
    statusLabel: "ISSUED",
    watermark: null,
    summaryCards,
    metaPairs: [
      ["Voucher No.", data.siv_number],
      ["Purpose", fieldValue(data.purpose)],
      ["Issued By", fieldValue(data.issued_by?.name)],
      ["Issued To", fieldValue(data.recipient?.name)]
    ],
    sections: [
      {
        title: "Issued Materials & Stock Ledger Movement",
        type: "table",
        headers,
        alignments,
        rows
      }
    ]
  });
}

// ===========================================================================
// Domain 2: Fleet & Facilities (D45, D47, D49)
// ===========================================================================

export function buildVehicleDispatchData(db, id, { includeFuelCost = false } = {}) {
  const trip = (db.vehicle_dispatches || []).find((item) => item.id === id);
  if (!trip) return null;

  const vehicle = (db.vehicles || []).find((v) => v.id === trip.vehicle_id) || null;
  const driver = publicUserSummary(db, trip.driver_id);
  const dispatchCard = trip.dispatch_card_id
    ? (db.dispatch_cards || []).find((d) => d.id === trip.dispatch_card_id)
    : null;
  const fuelLogs = (db.vehicle_fuel_logs || [])
    .filter((f) => f.vehicle_id === trip.vehicle_id)
    .slice(0, 5)
    .map((f) => ({
      voucher_number: f.voucher_number || f.id,
      litres: Number(f.litres || 0),
      odometer_km: Number(f.odometer_km || 0),
      logged_at: f.logged_at || null,
      ...(includeFuelCost ? { cost_usd: Number(f.cost_usd || 0) } : {})
    }));

  return {
    document_type: "vehicle_dispatch",
    id: trip.id,
    trip_number: trip.trip_number || trip.id,
    plate_number: trip.plate_number || vehicle?.plate_number || vehicle?.registration_number || "Vehicle",
    vehicle: vehicle
      ? {
          id: vehicle.id,
          make: vehicle.make || null,
          model: vehicle.model || null,
          year: vehicle.year || null,
          vehicle_type: vehicle.vehicle_type || null,
          vid_expiry_date: vehicle.vid_expiry_date || null,
          insurance_expiry_date: vehicle.insurance_expiry_date || null
        }
      : null,
    dispatch_card_id: trip.dispatch_card_id || null,
    dispatch_number: dispatchCard?.dispatch_number || trip.dispatch_card_id || null,
    driver_id: trip.driver_id || null,
    driver_name: driver?.name || trip.driver_name || "Driver",
    destination: trip.destination || "Site",
    purpose: trip.purpose || "Operational Dispatch",
    departure_odometer_km: trip.departure_odometer_km ?? null,
    return_odometer_km: trip.return_odometer_km ?? null,
    distance_travelled_km: trip.distance_travelled_km ?? (
      trip.return_odometer_km != null && trip.departure_odometer_km != null
        ? Number((Number(trip.return_odometer_km) - Number(trip.departure_odometer_km)).toFixed(1))
        : null
    ),
    status: trip.status || "ACTIVE",
    departed_at: trip.departed_at || trip.created_at || null,
    returned_at: trip.returned_at || null,
    return_notes: trip.return_notes || null,
    include_fuel_cost: Boolean(includeFuelCost),
    fuel_logs: fuelLogs,
    company: companyOf(db)
  };
}

export function buildVehicleDispatchPdfModel(data) {
  const status = String(data.status || "ACTIVE").toUpperCase();
  const watermark = status === "ACTIVE" ? "ACTIVE TRIP" : null;
  const sections = [
    {
      title: "Trip & Vehicle Details",
      type: "kv",
      rows: [
        ["Trip Number", data.trip_number],
        ["Plate / Registration", data.plate_number],
        ["Vehicle Make / Model", data.vehicle ? `${fieldValue(data.vehicle.make, "")} ${fieldValue(data.vehicle.model, "")}`.trim() || "Not recorded" : "Not recorded"],
        ["Driver", fieldValue(data.driver_name)],
        ["Destination", fieldValue(data.destination)],
        ["Purpose", fieldValue(data.purpose)],
        ["Linked Service Job", fieldValue(data.dispatch_number, "Standalone Trip")],
        ["Departure Odometer", data.departure_odometer_km !== null ? `${data.departure_odometer_km} km` : "Not recorded"],
        ["Departed At", data.departed_at ? humanizeTimestamp(data.departed_at) : "Not recorded"],
        ["Return Odometer", data.return_odometer_km !== null ? `${data.return_odometer_km} km` : "Pending Return"],
        ["Distance Travelled", data.distance_travelled_km !== null ? `${data.distance_travelled_km} km` : "Pending Return"],
        ["Returned At", data.returned_at ? humanizeTimestamp(data.returned_at) : "Pending Return"],
        ["Return Notes", fieldValue(data.return_notes, "None")]
      ]
    }
  ];

  if (data.fuel_logs.length > 0) {
    const headers = data.include_fuel_cost
      ? ["Voucher No.", "Litres", "Odometer (km)", "Cost (USD)", "Logged At"]
      : ["Voucher No.", "Litres", "Odometer (km)", "Logged At"];
    const alignments = data.include_fuel_cost
      ? ["left", "right", "right", "right", "left"]
      : ["left", "right", "right", "left"];
    sections.push({
      title: "Recent Vehicle Fuel Logs",
      type: "table",
      headers,
      alignments,
      rows: data.fuel_logs.map((f) => (
        data.include_fuel_cost
          ? [f.voucher_number, String(f.litres), String(f.odometer_km), formatMoneyCurrency(f.cost_usd, "USD"), f.logged_at ? humanizeTimestamp(f.logged_at) : "-"]
          : [f.voucher_number, String(f.litres), String(f.odometer_km), f.logged_at ? humanizeTimestamp(f.logged_at) : "-"]
      ))
    });
  }

  return buildControlledModel({
    company: data.company,
    documentType: "VEHICLE DISPATCH TRIP SHEET",
    documentTitle: `Vehicle Trip Log — ${data.trip_number}`,
    documentNumber: data.trip_number,
    issueTimestamp: data.departed_at,
    statusLabel: status,
    watermark,
    summaryCards: [
      { label: "Vehicle Plate", value: data.plate_number },
      { label: "Driver", value: data.driver_name },
      { label: "Destination", value: data.destination },
      { label: "Distance", value: data.distance_travelled_km !== null ? `${data.distance_travelled_km} km` : "In Transit" }
    ],
    metaPairs: [
      ["Trip Reference", data.trip_number],
      ["VID Expiry", fieldValue(data.vehicle?.vid_expiry_date)],
      ["Insurance Expiry", fieldValue(data.vehicle?.insurance_expiry_date)],
      ["Linked Dispatch", fieldValue(data.dispatch_number, "None")]
    ],
    sections
  });
}

export function buildMaintenanceRequestData(db, id) {
  const reqRecord = (db.maintenance_requests || []).find((item) => item.id === id);
  if (!reqRecord) return null;

  const vehicle = (db.vehicles || []).find((v) => v.id === reqRecord.vehicle_id) || null;
  const requester = publicUserSummary(db, reqRecord.requested_by);
  const approver = publicUserSummary(db, reqRecord.approved_by);
  const completer = publicUserSummary(db, reqRecord.completed_by);

  return {
    document_type: "maintenance_request",
    id: reqRecord.id,
    vehicle_id: reqRecord.vehicle_id,
    registration: reqRecord.registration || vehicle?.registration_number || vehicle?.plate_number || "Vehicle",
    vehicle_make_model: vehicle ? `${vehicle.make || ""} ${vehicle.model || ""}`.trim() : null,
    request_type: reqRecord.request_type,
    priority: reqRecord.priority || "normal",
    description: reqRecord.description || "",
    status: reqRecord.status || "Requested",
    requested_by: requester || { id: reqRecord.requested_by || null, name: reqRecord.requested_by || "Fleet" },
    approved_by: approver,
    completed_by: completer,
    completion_notes: reqRecord.completion_notes || null,
    created_at: reqRecord.created_at || null,
    updated_at: reqRecord.updated_at || null,
    company: companyOf(db)
  };
}

export function buildMaintenanceRequestPdfModel(data) {
  const s = String(data.status || "Requested").toUpperCase();
  const watermark = s === "REQUESTED"
    ? "PENDING APPROVAL"
    : s === "IN_PROGRESS"
      ? "IN PROGRESS"
      : s === "REJECTED"
        ? "REJECTED"
        : null;

  return buildControlledModel({
    company: data.company,
    documentType: "MAINTENANCE JOB CARD",
    documentTitle: `Maintenance Request — ${data.id}`,
    documentNumber: data.id,
    issueTimestamp: data.created_at,
    statusLabel: s,
    watermark,
    summaryCards: [
      { label: "Vehicle Reg.", value: data.registration },
      { label: "Request Type", value: fieldValue(data.request_type) },
      { label: "Priority", value: String(data.priority).toUpperCase() },
      { label: "Status", value: data.status }
    ],
    metaPairs: [
      ["Job Card ID", data.id],
      ["Vehicle", fieldValue(data.vehicle_make_model, data.registration)],
      ["Requested By", fieldValue(data.requested_by?.name)],
      ["Approved By", fieldValue(data.approved_by?.name, "Pending")]
    ],
    sections: [
      {
        title: "Work Scope & Execution Log",
        type: "kv",
        rows: [
          ["Work Description", fieldValue(data.description)],
          ["Requested At", data.created_at ? humanizeTimestamp(data.created_at) : "Not recorded"],
          ["Approved By", fieldValue(data.approved_by?.name, "Pending")],
          ["Completed By", fieldValue(data.completed_by?.name, "Not completed")],
          ["Completion Notes", fieldValue(data.completion_notes, "None")],
          ["Last Updated", data.updated_at ? humanizeTimestamp(data.updated_at) : "Not recorded"]
        ]
      }
    ]
  });
}

export function buildFleetComplianceReportData(db, filters = {}) {
  const warningDays = Number(filters.warningDays || 30);
  const statusFilter = filters.status ? String(filters.status).toLowerCase() : null;
  let vehicles = scanFleetCompliance({ warningDays, db });
  if (statusFilter && ["expired", "expiring_soon", "valid"].includes(statusFilter)) {
    vehicles = vehicles.filter((v) => v.overallStatus === statusFilter);
  }

  return {
    document_type: "fleet_compliance_report",
    warning_days: warningDays,
    status_filter: statusFilter || "all",
    generated_at: new Date().toISOString(),
    totals: {
      total: vehicles.length,
      expired: vehicles.filter((v) => v.overallStatus === "expired").length,
      expiring_soon: vehicles.filter((v) => v.overallStatus === "expiring_soon").length,
      valid: vehicles.filter((v) => v.overallStatus === "valid").length
    },
    vehicles,
    company: companyOf(db)
  };
}

export function buildFleetComplianceReportPdfModel(data) {
  const rows = data.vehicles.map((v) => {
    const vidCheck = v.checks.find((c) => c.category === "vid") || {};
    const insCheck = v.checks.find((c) => c.category === "insurance") || {};
    const fitCheck = v.checks.find((c) => c.category === "fitness") || {};
    return [
      fieldValue(v.registration || v.vehicleId),
      `${fieldValue(v.make, "")} ${fieldValue(v.model, "")}`.trim() || "-",
      vidCheck.expiryDate ? `${vidCheck.expiryDate} (${vidCheck.status})` : String(vidCheck.status || "missing"),
      insCheck.expiryDate ? `${insCheck.expiryDate} (${insCheck.status})` : String(insCheck.status || "missing"),
      fitCheck.expiryDate ? `${fitCheck.expiryDate} (${fitCheck.status})` : String(fitCheck.status || "missing"),
      String(v.overallStatus || "").toUpperCase()
    ];
  });

  return buildControlledModel({
    company: data.company,
    documentType: "FLEET COMPLIANCE REPORT",
    documentTitle: "Fleet Statutory & Compliance Register",
    documentNumber: `FLEET-COMP-${formatBusinessDate(data.generated_at)}`,
    issueTimestamp: data.generated_at,
    statusLabel: data.totals.expired > 0 ? "EXPIRED DOCS PRESENT" : "COMPLIANT",
    watermark: null,
    summaryCards: [
      { label: "Total Vehicles", value: String(data.totals.total) },
      { label: "Expired", value: String(data.totals.expired) },
      { label: "Expiring Soon", value: String(data.totals.expiring_soon) },
      { label: "Valid", value: String(data.totals.valid) }
    ],
    metaPairs: [
      ["Warning Horizon", `${data.warning_days} days`],
      ["Status Filter", data.status_filter],
      ["Generated At", humanizeTimestamp(data.generated_at)],
      ["Fleet Count", String(data.totals.total)]
    ],
    sections: [
      {
        title: "Vehicle Statutory Expiry Matrix",
        type: "table",
        headers: ["Registration", "Make / Model", "VID Certificate", "Insurance", "Roadworthiness", "Overall"],
        alignments: ["left", "left", "left", "left", "left", "center"],
        rows: rows.length > 0 ? rows : [["No matching vehicles recorded", "-", "-", "-", "-", "-"]]
      }
    ]
  });
}

// ===========================================================================
// Domain 3: HSE & Quality (D74, D75, D51, D50, D52)
// ===========================================================================

export function buildPpeChecklistData(db, id) {
  const rec = (db.pre_dispatch_ppe_checklists || []).find((item) => item.id === id);
  if (!rec) return null;

  const tech = publicUserSummary(db, rec.technician_id);
  const sup = publicUserSummary(db, rec.supervisor_id);

  const items = [
    { key: "hard_hat_pass", label: "Hard Hat / Safety Helmet", pass: Boolean(rec.hard_hat_pass) },
    { key: "metatarsal_boots_pass", label: "Metatarsal Safety Boots", pass: Boolean(rec.metatarsal_boots_pass) },
    { key: "heavy_chemical_gloves_pass", label: "Heavy Chemical Gloves", pass: Boolean(rec.heavy_chemical_gloves_pass) },
    { key: "safety_glasses_pass", label: "Safety Glasses / Goggles", pass: Boolean(rec.safety_glasses_pass) },
    { key: "high_vis_vest_pass", label: "High-Visibility Vest / Overalls", pass: Boolean(rec.high_vis_vest_pass) },
    { key: "respirator_mask_pass", label: "Respirator / Dust Mask", pass: Boolean(rec.respirator_mask_pass) },
    { key: "ear_protection_pass", label: "Hearing Protection", pass: Boolean(rec.ear_protection_pass) },
    { key: "fall_arrest_harness_pass", label: "Fall Arrest Harness", pass: Boolean(rec.fall_arrest_harness_pass) }
  ];

  return {
    document_type: "ppe_checklist",
    id: rec.id,
    checklist_number: rec.checklist_number || rec.id,
    dispatch_card_id: rec.dispatch_card_id || null,
    technician_id: rec.technician_id || null,
    technician_name: tech?.name || rec.technician_name || "Technician",
    supervisor_id: rec.supervisor_id || null,
    supervisor_name: sup?.name || rec.supervisor_name || "Supervisor",
    site_location: rec.site_location || "Site",
    all_items_passed: Boolean(rec.all_items_passed),
    status: rec.status || (rec.all_items_passed ? "PASSED" : "FAILED_BLOCKED"),
    inspected_at: rec.inspected_at || rec.created_at || null,
    items,
    company: companyOf(db)
  };
}

export function buildPpeChecklistPdfModel(data) {
  const passed = data.all_items_passed && String(data.status).toUpperCase() === "PASSED";
  return buildControlledModel({
    company: data.company,
    documentType: "PRE-DISPATCH PPE CHECKLIST",
    documentTitle: `PPE Inspection — ${data.checklist_number}`,
    documentNumber: data.checklist_number,
    issueTimestamp: data.inspected_at,
    statusLabel: data.status,
    watermark: passed ? null : "FAILED / STOP WORK",
    summaryCards: [
      { label: "Technician", value: data.technician_name },
      { label: "Supervisor", value: data.supervisor_name },
      { label: "Site Location", value: data.site_location },
      { label: "Verdict", value: passed ? "CLEARED FOR WORK" : "BLOCKED" }
    ],
    metaPairs: [
      ["Checklist No.", data.checklist_number],
      ["Dispatch Ref", fieldValue(data.dispatch_card_id)],
      ["Inspected At", data.inspected_at ? humanizeTimestamp(data.inspected_at) : "Not recorded"],
      ["Overall Pass", boolLabel(data.all_items_passed, "YES", "NO")]
    ],
    sections: [
      {
        title: "Mandatory 8-Point PPE Verification",
        type: "table",
        headers: ["#", "PPE Requirement", "Inspection Result"],
        alignments: ["right", "left", "center"],
        rows: data.items.map((item, idx) => [String(idx + 1), item.label, boolLabel(item.pass)])
      }
    ]
  });
}

export function buildToolboxTalkData(db, id) {
  const talk = (db.toolbox_talks || []).find((item) => item.id === id);
  if (!talk) return null;

  const sup = publicUserSummary(db, talk.supervisor_id);
  const attendees = (Array.isArray(talk.attendees) ? talk.attendees : []).map((a, idx) => {
    if (typeof a === "string") {
      return { line: idx + 1, name: a, role: "Crew Member" };
    }
    return {
      line: idx + 1,
      name: a?.name || a?.technician_name || a?.id || `Attendee ${idx + 1}`,
      role: a?.role || "Crew Member"
    };
  });

  return {
    document_type: "toolbox_talk",
    id: talk.id,
    talk_number: talk.talk_number || talk.id,
    talk_date: talk.talk_date || talk.created_at || null,
    topic: talk.topic || "Safety Briefing",
    supervisor_id: talk.supervisor_id || null,
    supervisor_name: sup?.name || talk.supervisor_name || "Supervisor",
    site_location: talk.site_location || "Site",
    hazards_identified: talk.hazards_identified || "Not recorded",
    control_measures: talk.control_measures || "Not recorded",
    attendees,
    created_at: talk.created_at || null,
    company: companyOf(db)
  };
}

export function buildToolboxTalkPdfModel(data) {
  return buildControlledModel({
    company: data.company,
    documentType: "TOOLBOX TALK RECORD",
    documentTitle: `Daily Safety Briefing — ${data.talk_number}`,
    documentNumber: data.talk_number,
    issueTimestamp: data.created_at || data.talk_date,
    statusLabel: "LOGGED",
    watermark: null,
    summaryCards: [
      { label: "Topic", value: data.topic },
      { label: "Site Location", value: data.site_location },
      { label: "Lead Supervisor", value: data.supervisor_name },
      { label: "Crew Attendees", value: String(data.attendees.length) }
    ],
    metaPairs: [
      ["Talk Number", data.talk_number],
      ["Briefing Date", fieldValue(data.talk_date)],
      ["Supervisor", data.supervisor_name],
      ["Site Location", data.site_location]
    ],
    sections: [
      {
        title: "Safety Briefing Summary",
        type: "kv",
        rows: [
          ["Topic Discussed", data.topic],
          ["Hazards Identified", data.hazards_identified],
          ["Control Measures", data.control_measures]
        ]
      },
      {
        title: "Attendance Register",
        type: "table",
        headers: ["#", "Attendee Name", "Role / Trade"],
        alignments: ["right", "left", "left"],
        rows: data.attendees.length > 0
          ? data.attendees.map((a) => [String(a.line), a.name, a.role])
          : [["1", "No attendees recorded", "-"]]
      }
    ]
  });
}

export function buildJsaRecordData(db, id) {
  const jsa = (db.jsa_records || []).find((item) => item.id === id);
  if (!jsa) return null;

  const assessor = publicUserSummary(db, jsa.assessed_by);
  const approver = publicUserSummary(db, jsa.approved_by);

  return {
    document_type: "jsa_record",
    id: jsa.id,
    dispatch_id: jsa.dispatch_id || null,
    job_description: jsa.job_description || "Field Job",
    site_location: jsa.site_location || "Site",
    assessed_by: assessor || { id: jsa.assessed_by || null, name: jsa.assessed_by || "Supervisor" },
    approved_by: approver,
    approved_at: jsa.approved_at || null,
    status: jsa.status || "Draft",
    overall_risk_score: jsa.overall_risk_score ?? 0,
    overall_risk_rating: jsa.overall_risk_rating || "Low",
    steps: (jsa.steps || []).map((s, idx) => ({
      step_number: s.step_number || idx + 1,
      work_step: s.work_step || "",
      hazard: s.hazard || "",
      likelihood: s.likelihood || 1,
      severity: s.severity || 1,
      risk_score: s.risk_score ?? Number(s.likelihood || 1) * Number(s.severity || 1),
      risk_rating: s.risk_rating || "Low",
      control_measures: s.control_measures || "",
      responsible_person: s.responsible_person || "Supervisor"
    })),
    created_at: jsa.created_at || null,
    company: companyOf(db)
  };
}

export function buildJsaRecordPdfModel(data) {
  const s = String(data.status || "Draft").toUpperCase();
  const watermark = s === "DRAFT"
    ? "DRAFT"
    : s === "SUBMITTED"
      ? "PENDING APPROVAL"
      : null;

  return buildControlledModel({
    company: data.company,
    documentType: "JOB SAFETY ANALYSIS (JSA)",
    documentTitle: `Job Safety Analysis — ${data.id}`,
    documentNumber: data.id,
    issueTimestamp: data.created_at,
    statusLabel: s,
    watermark,
    summaryCards: [
      { label: "Overall Risk", value: `${data.overall_risk_score} (${data.overall_risk_rating})` },
      { label: "Site Location", value: data.site_location },
      { label: "Job Steps", value: String(data.steps.length) },
      { label: "Assessed By", value: fieldValue(data.assessed_by?.name) }
    ],
    metaPairs: [
      ["JSA Reference", data.id],
      ["Linked Dispatch", fieldValue(data.dispatch_id)],
      ["Approved By", fieldValue(data.approved_by?.name, "Pending")],
      ["Approved At", data.approved_at ? humanizeTimestamp(data.approved_at) : "Pending"]
    ],
    sections: [
      {
        title: "Job Scope",
        type: "kv",
        rows: [
          ["Job Description", data.job_description],
          ["Site Location", data.site_location],
          ["Assessed By", fieldValue(data.assessed_by?.name)]
        ]
      },
      {
        title: "Hazard & Risk Control Matrix",
        type: "table",
        headers: ["Step", "Work Activity", "Hazard", "Score / Rating", "Control Measures", "Responsible"],
        alignments: ["right", "left", "left", "center", "left", "left"],
        rows: data.steps.map((st) => [
          String(st.step_number),
          st.work_step,
          st.hazard,
          `${st.risk_score} (${st.risk_rating})`,
          st.control_measures,
          st.responsible_person
        ])
      }
    ]
  });
}

export function buildQualityInspectionData(db, id) {
  const qi = (db.quality_inspections || []).find((item) => item.id === id);
  if (!qi) return null;

  const inspector = publicUserSummary(db, qi.inspector_id);
  const signer = publicUserSummary(db, qi.signed_off_by);

  return {
    document_type: "quality_inspection",
    id: qi.id,
    dispatch_id: qi.dispatch_id || null,
    inspection_type: qi.inspection_type || "final",
    status: qi.status || "In_Progress",
    verdict: qi.verdict || "Pending",
    inspector: inspector || { id: qi.inspector_id || null, name: qi.inspector_id || "QA Inspector" },
    signed_off_by: signer,
    signed_off_at: qi.signed_off_at || null,
    items: (qi.items || []).map((item, idx) => ({
      item_number: item.item_number || idx + 1,
      description: item.description || "",
      is_critical: Boolean(item.is_critical),
      result: item.result || "pending",
      notes: item.notes || "-"
    })),
    created_at: qi.created_at || null,
    company: companyOf(db)
  };
}

export function buildQualityInspectionPdfModel(data) {
  const s = String(data.status || "In_Progress").toUpperCase();
  const verdict = String(data.verdict || "Pending").toUpperCase();
  const watermark = s === "IN_PROGRESS"
    ? "IN PROGRESS"
    : s === "SUBMITTED"
      ? "PENDING QA SIGN-OFF"
      : verdict === "FAIL"
        ? "FAIL / HOLD"
        : null;

  return buildControlledModel({
    company: data.company,
    documentType: "QUALITY CONTROL INSPECTION",
    documentTitle: `QA Inspection Certificate — ${data.id}`,
    documentNumber: data.id,
    issueTimestamp: data.created_at,
    statusLabel: `${data.status} / ${data.verdict}`,
    watermark,
    summaryCards: [
      { label: "Inspection Type", value: String(data.inspection_type).toUpperCase() },
      { label: "Verdict", value: String(data.verdict) },
      { label: "Checklist Items", value: String(data.items.length) },
      { label: "Linked Dispatch", value: fieldValue(data.dispatch_id) }
    ],
    metaPairs: [
      ["Inspection ID", data.id],
      ["Inspector", fieldValue(data.inspector?.name)],
      ["Signed Off By", fieldValue(data.signed_off_by?.name, "Pending")],
      ["Signed Off At", data.signed_off_at ? humanizeTimestamp(data.signed_off_at) : "Pending"]
    ],
    sections: [
      {
        title: "Checklist Verification Results",
        type: "table",
        headers: ["#", "Critical", "Inspection Criterion", "Result", "Notes"],
        alignments: ["right", "center", "left", "center", "left"],
        rows: data.items.map((item) => [
          String(item.item_number),
          item.is_critical ? "YES" : "No",
          item.description,
          String(item.result).toUpperCase(),
          fieldValue(item.notes, "-")
        ])
      }
    ]
  });
}

export function buildHseIncidentData(db, id) {
  const inc = (db.hse_incident_reports || []).find((item) => item.id === id);
  if (!inc) return null;

  const reporter = publicUserSummary(db, inc.reported_by);

  return {
    document_type: "hse_incident",
    id: inc.id,
    incident_number: inc.incident_number || inc.id,
    incident_date: inc.incident_date || inc.created_at || null,
    site_location: inc.site_location || "Site",
    severity: inc.severity || "LOW",
    status: inc.status || "OPEN",
    reported_by: inc.reported_by || null,
    reported_by_name: reporter?.name || inc.reported_by_name || "Reporter",
    description: inc.description || "",
    immediate_action_taken: inc.immediate_action_taken || "Not recorded",
    root_cause: inc.root_cause || "Under Investigation",
    corrective_preventative_action: inc.corrective_preventative_action || "Pending CAPA",
    created_at: inc.created_at || null,
    company: companyOf(db)
  };
}

export function buildHseIncidentPdfModel(data) {
  const status = String(data.status || "OPEN").toUpperCase();
  const watermark = status === "CLOSED" ? null : "OPEN INVESTIGATION";

  return buildControlledModel({
    company: data.company,
    documentType: "HSE INCIDENT REPORT",
    documentTitle: `HSE Incident & CAPA Report — ${data.incident_number}`,
    documentNumber: data.incident_number,
    issueTimestamp: data.created_at || data.incident_date,
    statusLabel: `${data.severity} / ${status}`,
    watermark,
    summaryCards: [
      { label: "Severity", value: String(data.severity) },
      { label: "Status", value: status },
      { label: "Site Location", value: data.site_location },
      { label: "Reported By", value: data.reported_by_name }
    ],
    metaPairs: [
      ["Incident No.", data.incident_number],
      ["Incident Date", fieldValue(data.incident_date)],
      ["Reported By", data.reported_by_name],
      ["Site Location", data.site_location]
    ],
    sections: [
      {
        title: "Incident Narrative & Root Cause Analysis",
        type: "kv",
        rows: [
          ["Event Description", data.description],
          ["Immediate Action Taken", data.immediate_action_taken],
          ["Root Cause", data.root_cause],
          ["Corrective & Preventative Action (CAPA)", data.corrective_preventative_action]
        ]
      }
    ]
  });
}

// ===========================================================================
// Domain 4: HR & Artisan Compliance (D55/D56/D72/D76, D58)
// ===========================================================================

export function buildArtisanComplianceData(db, userId) {
  const artisanSummary = publicUserSummary(db, userId);
  const qualifications = (db.artisan_qualifications || []).filter((q) => q.technician_id === userId);
  const inductions = (db.mine_site_inductions || []).filter((i) => i.technician_id === userId);
  const rawDocs = (db.artisan_documents || []).filter((d) => d.technician_id === userId);

  if (!artisanSummary && qualifications.length === 0 && inductions.length === 0 && rawDocs.length === 0) {
    return null;
  }

  const fallbackName = artisanSummary?.name
    || qualifications[0]?.technician_name
    || inductions[0]?.technician_name
    || userId;

  const enrichedQualifications = qualifications.map((q) => {
    const expiryMeta = calculateExpiryCategory(q.expiry_date);
    return {
      qualification_type: q.qualification_type || "Qualification",
      trade_discipline: q.trade_discipline || artisanSummary?.trade || "-",
      certificate_number: q.certificate_number || "-",
      issuing_authority: q.issuing_authority || "-",
      issue_date: q.issue_date || "-",
      expiry_date: q.expiry_date || "-",
      status: expiryMeta?.category || q.status || "VALID"
    };
  });

  const enrichedInductions = inductions.map((i) => {
    const expiryMeta = calculateExpiryCategory(i.expiry_date);
    return {
      mine_site: i.mine_site || "Mine Site",
      induction_card_number: i.induction_card_number || "-",
      induction_date: i.induction_date || "-",
      expiry_date: i.expiry_date || "-",
      medical_fit_to_work_pass: i.medical_fit_to_work_pass !== undefined ? Boolean(i.medical_fit_to_work_pass) : null,
      status: expiryMeta?.category || i.status || "VALID"
    };
  });

  const compliance = checkComplianceStatus({ technicianId: userId, db });
  const portfolio = getDocumentsForArtisan({ technicianId: userId, db });
  const documentItems = Object.entries(DOCUMENT_TYPES).map(([key, cfg]) => {
    const entry = portfolio[key];
    return {
      document_type: cfg.label,
      required: cfg.required,
      status: entry?.status || "missing",
      document_number: entry?.active?.document_number || "-",
      expiry_date: entry?.active?.expiry_date || "-"
    };
  });

  const hasExpiredQual = enrichedQualifications.some((q) => String(q.status).toUpperCase() === "EXPIRED");
  const hasExpiredInd = enrichedInductions.some((i) => String(i.status).toUpperCase() === "EXPIRED");
  const overallCompliant = Boolean(compliance.compliant && !hasExpiredQual && !hasExpiredInd);

  return {
    document_type: "artisan_compliance",
    user_id: userId,
    artisan: artisanSummary || { id: userId, name: fallbackName, role: "Technician", trade: qualifications[0]?.trade_discipline || null },
    overall_compliant: overallCompliant,
    compliance_issues: compliance.issues || [],
    qualifications: enrichedQualifications,
    inductions: enrichedInductions,
    documents: documentItems,
    generated_at: new Date().toISOString(),
    company: companyOf(db)
  };
}

export function buildArtisanCompliancePdfModel(data) {
  return buildControlledModel({
    company: data.company,
    documentType: "ARTISAN COMPLIANCE DOSSIER",
    documentTitle: `Artisan Compliance & Induction Dossier — ${data.artisan.name}`,
    documentNumber: `ART-${data.user_id}`,
    issueTimestamp: data.generated_at,
    statusLabel: data.overall_compliant ? "COMPLIANT" : "NON_COMPLIANT",
    watermark: data.overall_compliant ? null : "NON-COMPLIANT",
    summaryCards: [
      { label: "Artisan", value: data.artisan.name },
      { label: "Trade / Role", value: data.artisan.trade || data.artisan.role || "Technician" },
      { label: "Qualifications", value: String(data.qualifications.length) },
      { label: "Mine Inductions", value: String(data.inductions.length) }
    ],
    metaPairs: [
      ["Employee / Artisan ID", data.user_id],
      ["Trade Discipline", fieldValue(data.artisan.trade, "General")],
      ["Vault Gate Status", data.overall_compliant ? "CLEARED" : "ACTION REQUIRED"],
      ["Open Issues", String(data.compliance_issues.length)]
    ],
    sections: [
      {
        title: "Trade Qualifications & Licenses",
        type: "table",
        headers: ["Qualification", "Cert Number", "Authority", "Issue Date", "Expiry Date", "Status"],
        alignments: ["left", "left", "left", "left", "left", "center"],
        rows: data.qualifications.length > 0
          ? data.qualifications.map((q) => [q.qualification_type, q.certificate_number, q.issuing_authority, q.issue_date, q.expiry_date, String(q.status)])
          : [["No qualifications recorded", "-", "-", "-", "-", "-"]]
      },
      {
        title: "Mine Site Inductions",
        type: "table",
        headers: ["Mine Site", "Card No.", "Induction Date", "Expiry Date", "Medical Fit", "Status"],
        alignments: ["left", "left", "left", "left", "center", "center"],
        rows: data.inductions.length > 0
          ? data.inductions.map((i) => [
              i.mine_site,
              i.induction_card_number,
              i.induction_date,
              i.expiry_date,
              i.medical_fit_to_work_pass === null ? "-" : boolLabel(i.medical_fit_to_work_pass),
              String(i.status)
            ])
          : [["No mine site inductions recorded", "-", "-", "-", "-", "-"]]
      },
      {
        title: "Certification Vault Requirements",
        type: "table",
        headers: ["Document Category", "Required", "Active Ref", "Expiry Date", "Vault Status"],
        alignments: ["left", "center", "left", "left", "center"],
        rows: data.documents.map((d) => [
          d.document_type,
          d.required ? "Required" : "Optional",
          d.document_number,
          d.expiry_date,
          String(d.status).toUpperCase()
        ])
      }
    ]
  });
}

export function buildLeaveRequestData(db, id, { includeMedicalRef = true } = {}) {
  const reqRecord = (db.leave_requests || []).find((item) => item.id === id);
  if (!reqRecord) return null;

  const employee = publicUserSummary(db, reqRecord.user_id);
  const approver = publicUserSummary(db, reqRecord.approved_by);
  const rejecter = publicUserSummary(db, reqRecord.rejected_by);

  return {
    document_type: "leave_request",
    id: reqRecord.id,
    user_id: reqRecord.user_id,
    employee: employee || { id: reqRecord.user_id, name: reqRecord.user_id, role: null, trade: null },
    leave_type: reqRecord.leave_type || "annual",
    start_date: reqRecord.start_date,
    end_date: reqRecord.end_date,
    days: Number(reqRecord.days || 0),
    reason: reqRecord.reason || null,
    ...(includeMedicalRef ? { medical_cert_ref: reqRecord.medical_cert_ref || null } : {}),
    include_medical_ref: Boolean(includeMedicalRef),
    status: reqRecord.status || "Draft",
    submitted_at: reqRecord.submitted_at || null,
    approved_by: approver,
    approved_at: reqRecord.approved_at || null,
    rejected_by: rejecter,
    rejected_at: reqRecord.rejected_at || null,
    rejection_reason: reqRecord.rejection_reason || null,
    cancelled_at: reqRecord.cancelled_at || null,
    created_at: reqRecord.created_at || null,
    company: companyOf(db)
  };
}

export function buildLeaveRequestPdfModel(data) {
  const s = String(data.status || "Draft").toUpperCase();
  const watermark = s === "DRAFT"
    ? "DRAFT"
    : s === "SUBMITTED"
      ? "PENDING APPROVAL"
      : s === "REJECTED"
        ? "REJECTED"
        : s === "CANCELLED"
          ? "CANCELLED"
          : null;

  const detailRows = [
    ["Employee Name", fieldValue(data.employee?.name)],
    ["Role / Trade", fieldValue(data.employee?.trade || data.employee?.role)],
    ["Leave Category", String(data.leave_type).toUpperCase()],
    ["Start Date", fieldValue(data.start_date)],
    ["End Date", fieldValue(data.end_date)],
    ["Business Days", String(data.days)],
    ["Reason / Notes", fieldValue(data.reason, "Not specified")]
  ];

  if (data.include_medical_ref) {
    detailRows.push(["Medical Cert Reference", fieldValue(data.medical_cert_ref, "N/A")]);
  }

  detailRows.push(
    ["Submitted At", data.submitted_at ? humanizeTimestamp(data.submitted_at) : "Not submitted"],
    ["Decision Status", data.status],
    ["Approved By", fieldValue(data.approved_by?.name, "-")],
    ["Approved At", data.approved_at ? humanizeTimestamp(data.approved_at) : "-"]
  );

  if (data.rejected_by || data.rejection_reason) {
    detailRows.push(["Rejected By", fieldValue(data.rejected_by?.name, "-")]);
    detailRows.push(["Rejection Reason", fieldValue(data.rejection_reason, "-")]);
  }

  return buildControlledModel({
    company: data.company,
    documentType: "LEAVE REQUEST RECORD",
    documentTitle: `Leave Authorization Record — ${data.id}`,
    documentNumber: data.id,
    issueTimestamp: data.created_at,
    statusLabel: s,
    watermark,
    summaryCards: [
      { label: "Employee", value: data.employee?.name || data.user_id },
      { label: "Leave Type", value: String(data.leave_type).toUpperCase() },
      { label: "Duration", value: `${data.days} day(s)` },
      { label: "Period", value: `${data.start_date} to ${data.end_date}` }
    ],
    metaPairs: [
      ["Leave Request ID", data.id],
      ["Employee ID", data.user_id],
      ["Status", data.status],
      ["Approved By", fieldValue(data.approved_by?.name, "Pending")]
    ],
    sections: [
      {
        title: "Leave Entitlement & Authorization Details",
        type: "kv",
        rows: detailRows
      }
    ]
  });
}
