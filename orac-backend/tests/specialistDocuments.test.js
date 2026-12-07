import assert from "node:assert/strict";
import test from "node:test";
import documentsRouter from "../src/modules/documents/routes.js";
import * as spec from "../src/controllers/specialistDocumentsController.js";

function makeRes() {
  return {
    statusCode: 200,
    sent: 0,
    contentType: null,
    headers: {},
    body: undefined,
    open() { if (this.sent > 0) throw new Error("Second response attempted"); },
    status(c) { this.statusCode = c; return this; },
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; return this; },
    type(t) { this.open(); this.contentType = t; return this; },
    json(b) { this.open(); this.sent += 1; this.body = b; return this; },
    send(b) { this.open(); this.sent += 1; this.body = b; return this; }
  };
}

function runParam(handler, db, userId, params = {}, query = {}) {
  const r = makeRes();
  handler({ db, user: userId ? { id: userId } : undefined, params, query }, r);
  return r;
}

const ALL_12_ROLES = [
  "Admin",
  "Management",
  "Sales",
  "Finance",
  "Operations",
  "Supervisor",
  "Technician",
  "Client Viewer",
  "Procurement & Stores",
  "Fleet & Facilities",
  "HSE & Quality",
  "Human Resources"
];

const actorFor = {
  Admin: "admin",
  Management: "mgmt",
  Sales: "sales",
  Finance: "finance",
  Operations: "ops",
  Supervisor: "sup1",
  Technician: "tech1",
  "Client Viewer": "cli1_user",
  "Procurement & Stores": "proc1",
  "Fleet & Facilities": "fleet1",
  "HSE & Quality": "hse1",
  "Human Resources": "hr1"
};

function specialistFixture() {
  const futureDate = "2028-06-30";
  const pastDate = "2022-01-01";
  return {
    company_profile: {
      company_name: "Orac Systems Demo",
      legal_name: "Handon Enterprises Demo Ltd",
      tax_registration: "TPIN-DEMO-9001",
      payment_instructions: "EFT Demo Bank Acc 100200300 (Test Only)"
    },
    users: [
      { id: "admin", name: "Admin Demo", role: "Admin", is_active: true },
      { id: "mgmt", name: "Management Demo", role: "Management", is_active: true },
      { id: "sales", name: "Sales Demo", role: "Sales", is_active: true },
      { id: "finance", name: "Finance Demo", role: "Finance", is_active: true },
      { id: "ops", name: "Ops Demo", role: "Operations", is_active: true },
      { id: "sup1", name: "Sup One", role: "Supervisor", is_active: true },
      {
        id: "tech1",
        name: "Artisan One",
        role: "Technician",
        trade: "Boilermaker",
        is_active: true,
        hourly_rate: 999,
        ecocash_number: "0770000001",
        pin_hash: "secret-pin-hash",
        password_hash: "secret-pw-hash",
        bank_account: "123456789"
      },
      { id: "tech2", name: "Artisan Two", role: "Technician", trade: "Electrician", is_active: true, hourly_rate: 888 },
      { id: "cli1_user", name: "Client Viewer Demo", role: "Client Viewer", client_id: "c1", is_active: true },
      { id: "proc1", name: "Procurement Officer", role: "Procurement & Stores", is_active: true },
      { id: "fleet1", name: "Fleet Coordinator", role: "Fleet & Facilities", is_active: true },
      { id: "hse1", name: "HSE Officer", role: "HSE & Quality", is_active: true },
      { id: "hr1", name: "HR Officer", role: "Human Resources", is_active: true },
      { id: "inactive", name: "Inactive", role: "Admin", is_active: false }
    ],
    suppliers: [
      { id: "sup_co1", name: "Demo Bearing Supply Ltd", contact_person: "K. Moyo", email: "orders@demo-supply.invalid", address: "42 Industrial Way" }
    ],
    procurement_requests: [
      {
        id: "pr_1",
        pr_number: "PR-2026-001",
        department: "Mechanical Workshops",
        priority: "URGENT",
        required_by_date: "2026-12-15",
        status: "APPROVED",
        currency: "USD",
        total_estimated_amount: 450,
        justification: "Urgent liner bolts <script>alert(1)</script> for crusher assembly",
        requested_by: "sup1",
        requested_by_name: "Sup One",
        approval: { action: "APPROVE", decided_by: "mgmt", decided_by_name: "Management Demo", decided_at: "2026-12-06T09:00:00Z", comments: "Approved for immediate dispatch" },
        supplier_po_id: "spo_1",
        items: [{ id: "pri_1", item_code: "BOLT-M24", description: "M24 High Tensile Bolt", quantity: 100, unit_of_measure: "EA", estimated_unit_cost: 4.5, total_estimated: 450 }],
        created_at: "2026-12-05T08:00:00Z"
      },
      {
        id: "pr_draft",
        pr_number: "PR-2026-002",
        department: "Electrical",
        priority: "NORMAL",
        status: "PENDING_APPROVAL",
        currency: "USD",
        total_estimated_amount: 120,
        justification: "Spare contactors",
        requested_by: "sup1",
        items: [{ item_code: "CON-40A", description: "40A Contactor", quantity: 2, unit_of_measure: "EA", estimated_unit_cost: 60, total_estimated: 120 }],
        created_at: "2026-12-06T08:00:00Z"
      }
    ],
    supplier_pos: [
      {
        id: "spo_1",
        po_number: "SPO-2026-001",
        procurement_request_id: "pr_1",
        supplier_id: "sup_co1",
        supplier_name: "Demo Bearing Supply Ltd",
        currency: "USD",
        payment_terms: "Net 30",
        expected_delivery_date: "2026-12-12",
        status: "ISSUED",
        subtotal: 450,
        tax_total: 67.5,
        total_amount: 517.5,
        created_by: "proc1",
        items: [{ item_code: "BOLT-M24", description: "M24 High Tensile Bolt", quantity: 100, unit_of_measure: "EA", unit_price: 4.5, tax_rate: 15, total_price: 450 }],
        created_at: "2026-12-06T10:00:00Z"
      }
    ],
    goods_received_notes: [
      {
        id: "grn_1",
        grn_number: "GRN-2026-001",
        supplier_po_id: "spo_1",
        po_number: "SPO-2026-001",
        supplier_id: "sup_co1",
        supplier_name: "Demo Bearing Supply Ltd",
        delivery_note_ref: "DN-SUP-881",
        received_date: "2026-12-07T08:30:00Z",
        received_by: "proc1",
        received_by_name: "Procurement Officer",
        items: [
          { item_code: "BOLT-M24", description: "M24 High Tensile Bolt", received_quantity: 96, rejected_quantity: 4, rejection_reason: "Damaged threads on 4 units", quantity_before: 10, quantity_after: 106 }
        ],
        created_at: "2026-12-07T08:35:00Z"
      }
    ],
    store_issue_vouchers: [
      {
        id: "siv_1",
        siv_number: "SIV-2026-001",
        dispatch_card_id: "dc_1",
        technician_id: "tech1",
        requested_by: "tech1",
        purpose: "Crusher Liner Replacement",
        issued_by: "proc1",
        issued_by_name: "Procurement Officer",
        items: [{ item_code: "BOLT-M24", item_name: "M24 High Tensile Bolt", quantity_issued: 24, unit_cost: 4.5, line_total_cost: 108, quantity_before: 106, quantity_after: 82 }],
        created_at: "2026-12-07T09:00:00Z"
      }
    ],
    dispatch_cards: [
      { id: "dc_1", dispatch_number: "DC-2026-019" }
    ],
    vehicles: [
      {
        id: "veh_1",
        registration_number: "AFG-4421",
        plate_number: "AFG-4421",
        make: "Toyota",
        model: "Hilux 4x4",
        year: 2023,
        vehicle_type: "service_bakkie",
        current_odometer_km: 54210,
        vid_expiry_date: futureDate,
        insurance_expiry_date: futureDate,
        fitness_expiry_date: futureDate,
        status: "AVAILABLE"
      },
      {
        id: "veh_exp",
        registration_number: "AEB-1190",
        plate_number: "AEB-1190",
        make: "Isuzu",
        model: "NPR Truck",
        year: 2021,
        vehicle_type: "utility_truck",
        current_odometer_km: 120400,
        vid_expiry_date: pastDate,
        insurance_expiry_date: futureDate,
        fitness_expiry_date: futureDate,
        status: "LOCKED"
      }
    ],
    vehicle_dispatches: [
      {
        id: "vd_1",
        trip_number: "TRP-2026-014",
        vehicle_id: "veh_1",
        plate_number: "AFG-4421",
        dispatch_card_id: "dc_1",
        driver_id: "tech1",
        driver_name: "Artisan One",
        destination: "Training Mine — Primary Crusher",
        purpose: "Deliver spares and perform mechanical overhaul",
        departure_odometer_km: 54100,
        return_odometer_km: 54210,
        distance_travelled_km: 110,
        status: "COMPLETED",
        departed_at: "2026-12-07T06:00:00Z",
        returned_at: "2026-12-07T11:30:00Z",
        return_notes: "Returned clean with full tool kit"
      },
      {
        id: "vd_active",
        trip_number: "TRP-2026-015",
        vehicle_id: "veh_1",
        plate_number: "AFG-4421",
        driver_id: "tech1",
        driver_name: "Artisan One",
        destination: "North Shaft",
        purpose: "Emergency callout",
        departure_odometer_km: 54210,
        status: "ACTIVE",
        departed_at: "2026-12-07T12:00:00Z"
      }
    ],
    vehicle_fuel_logs: [
      { id: "fuel_1", vehicle_id: "veh_1", voucher_number: "FV-901", litres: 52.5, cost_usd: 84.0, odometer_km: 54080, logged_at: "2026-12-06T16:00:00Z" }
    ],
    maintenance_requests: [
      {
        id: "maint_1",
        vehicle_id: "veh_1",
        registration: "AFG-4421",
        request_type: "scheduled_service",
        description: "55,000 km major service + brake pad inspection",
        priority: "high",
        status: "Completed",
        requested_by: "fleet1",
        approved_by: "mgmt",
        completed_by: "fleet1",
        completion_notes: "Replaced front pads and oil filter",
        created_at: "2026-12-05T07:00:00Z",
        updated_at: "2026-12-06T15:00:00Z"
      }
    ],
    pre_dispatch_ppe_checklists: [
      {
        id: "ppe_1",
        checklist_number: "PPE-100201",
        dispatch_card_id: "dc_1",
        technician_id: "tech1",
        technician_name: "Artisan One",
        supervisor_id: "sup1",
        supervisor_name: "Sup One",
        site_location: "Training Mine Pit B",
        hard_hat_pass: true,
        metatarsal_boots_pass: true,
        heavy_chemical_gloves_pass: true,
        safety_glasses_pass: true,
        high_vis_vest_pass: true,
        respirator_mask_pass: true,
        ear_protection_pass: true,
        fall_arrest_harness_pass: true,
        all_items_passed: true,
        status: "PASSED",
        inspected_at: "2026-12-07T06:15:00Z"
      },
      {
        id: "ppe_fail",
        checklist_number: "PPE-100202",
        dispatch_card_id: "dc_1",
        technician_id: "tech1",
        technician_name: "Artisan One",
        supervisor_id: "sup1",
        supervisor_name: "Sup One",
        site_location: "Training Mine Pit B",
        hard_hat_pass: true,
        metatarsal_boots_pass: true,
        heavy_chemical_gloves_pass: false,
        safety_glasses_pass: true,
        high_vis_vest_pass: true,
        respirator_mask_pass: true,
        ear_protection_pass: true,
        fall_arrest_harness_pass: true,
        all_items_passed: false,
        status: "FAILED_BLOCKED",
        inspected_at: "2026-12-07T06:20:00Z"
      }
    ],
    toolbox_talks: [
      {
        id: "tbt_1",
        talk_number: "TBT-4401",
        talk_date: "2026-12-07",
        topic: "Lockout-Tagout (LOTO) Isolation on Primary Crusher",
        supervisor_id: "sup1",
        supervisor_name: "Sup One",
        site_location: "Training Mine — Crusher Plant",
        hazards_identified: "Stored mechanical energy, pinch points, overhead rigging",
        control_measures: "Personal padlocks verified, zero-energy test completed, exclusion zone taped",
        attendees: [
          { technician_id: "tech1", name: "Artisan One", role: "Boilermaker" },
          "Artisan Two"
        ],
        created_at: "2026-12-07T06:30:00Z"
      }
    ],
    jsa_records: [
      {
        id: "jsa_1",
        dispatch_id: "dc_1",
        job_description: "Replace Manganese Concave Liners",
        site_location: "Training Mine — Crusher Plant",
        assessed_by: "sup1",
        approved_by: "hse1",
        approved_at: "2026-12-07T06:45:00Z",
        status: "Approved",
        overall_risk_score: 9,
        overall_risk_rating: "Medium",
        steps: [
          {
            step_number: 1,
            work_step: "Isolate crusher drive motor",
            hazard: "Unexpected start-up",
            likelihood: 1,
            severity: 5,
            risk_score: 5,
            risk_rating: "Medium",
            control_measures: "Apply personal LOTO padlock and prove dead",
            responsible_person: "Sup One"
          }
        ],
        created_at: "2026-12-07T06:35:00Z"
      }
    ],
    quality_inspections: [
      {
        id: "qi_1",
        dispatch_id: "dc_1",
        inspection_type: "final",
        status: "Signed_Off",
        verdict: "Pass",
        inspector_id: "sup1",
        signed_off_by: "hse1",
        signed_off_at: "2026-12-07T11:45:00Z",
        items: [
          { item_number: 1, description: "All liner bolts torqued to 420 Nm", is_critical: true, result: "pass", notes: "Verified with calibrated wrench" }
        ],
        created_at: "2026-12-07T11:15:00Z"
      }
    ],
    hse_incident_reports: [
      {
        id: "inc_1",
        incident_number: "INC-2026-009",
        incident_date: "2026-12-06",
        site_location: "Training Mine — Crusher Plant",
        severity: "NEAR_MISS",
        status: "OPEN",
        reported_by: "tech1",
        reported_by_name: "Artisan One",
        description: "Loose handrail pin spotted on access platform before shift start",
        immediate_action_taken: "Barricaded walkway and tagged handrail out of service",
        root_cause: "Vibration fatigue on retaining cotter pin",
        corrective_preventative_action: "Replace with castle nut and locking split pin",
        created_at: "2026-12-06T09:15:00Z"
      }
    ],
    artisan_qualifications: [
      {
        id: "qual_1",
        technician_id: "tech1",
        technician_name: "Artisan One",
        trade_discipline: "Boilermaker",
        qualification_type: "National Journeyman Class 1",
        certificate_number: "JMC-88210",
        issuing_authority: "Ministry of Labour",
        issue_date: "2020-02-01",
        expiry_date: futureDate,
        status: "VALID"
      }
    ],
    mine_site_inductions: [
      {
        id: "ind_1",
        technician_id: "tech1",
        technician_name: "Artisan One",
        mine_site: "TRAINING MINE",
        induction_card_number: "IND-TM-551",
        induction_date: "2026-01-15",
        expiry_date: futureDate,
        medical_fit_to_work_pass: true,
        status: "VALID"
      }
    ],
    artisan_documents: [
      { id: "ad_1", technician_id: "tech1", document_type: "journeyman_card", document_number: "JMC-88210", expiry_date: futureDate, status: "Verified", created_at: "2026-01-10T08:00:00Z" },
      { id: "ad_2", technician_id: "tech1", document_type: "trade_certificate", document_number: "TC-441", status: "Verified", created_at: "2026-01-10T08:05:00Z" },
      { id: "ad_3", technician_id: "tech1", document_type: "safety_certificate", document_number: "SAFE-910", expiry_date: futureDate, status: "Verified", created_at: "2026-01-10T08:10:00Z" },
      { id: "ad_4", technician_id: "tech1", document_type: "medical_fitness", document_number: "MED-301", expiry_date: futureDate, status: "Verified", created_at: "2026-01-10T08:15:00Z" }
    ],
    leave_requests: [
      {
        id: "lv_1",
        user_id: "tech1",
        leave_type: "sick",
        start_date: "2026-12-10",
        end_date: "2026-12-11",
        days: 2,
        reason: "Dental surgery recovery",
        medical_cert_ref: "CLINIC-MED-7741",
        status: "Approved",
        submitted_at: "2026-12-05T10:00:00Z",
        approved_by: "hr1",
        approved_at: "2026-12-05T14:00:00Z",
        created_at: "2026-12-05T09:30:00Z"
      },
      {
        id: "lv_pend",
        user_id: "tech1",
        leave_type: "annual",
        start_date: "2026-12-20",
        end_date: "2026-12-22",
        days: 3,
        reason: "Year-end rest",
        status: "Submitted",
        submitted_at: "2026-12-06T11:00:00Z",
        created_at: "2026-12-06T10:50:00Z"
      }
    ]
  };
}

function assertPdfSuccess(res, expectedFilenameFragment) {
  assert.equal(res.statusCode, 200);
  assert.equal(res.contentType, "application/pdf");
  assert.ok(Buffer.isBuffer(res.body));
  assert.equal(res.body.subarray(0, 8).toString("latin1"), "%PDF-1.4");
  if (expectedFilenameFragment) {
    assert.match(res.headers["content-disposition"] || "", new RegExp(expectedFilenameFragment));
  }
}

test("12-role RBAC matrix and missing-ID anti-oracle enforcement across all 14 specialist documents", () => {
  const db = specialistFixture();
  const cases = [
    {
      name: "Purchase Requisition (PR)",
      getData: spec.getPurchaseRequisitionDocument,
      getPdf: spec.getPurchaseRequisitionPdf,
      params: { id: "pr_1" },
      missingParams: { id: "pr_missing" },
      allowed: ["Admin", "Management", "Finance", "Operations", "Procurement & Stores", "Supervisor"]
    },
    {
      name: "Supplier Purchase Order",
      getData: spec.getSupplierPoDocument,
      getPdf: spec.getSupplierPoPdf,
      params: { id: "spo_1" },
      missingParams: { id: "spo_missing" },
      allowed: ["Admin", "Management", "Finance", "Operations", "Procurement & Stores"]
    },
    {
      name: "Goods Received Note (GRN)",
      getData: spec.getGoodsReceivedNoteDocument,
      getPdf: spec.getGoodsReceivedNotePdf,
      params: { id: "grn_1" },
      missingParams: { id: "grn_missing" },
      allowed: ["Admin", "Management", "Finance", "Operations", "Procurement & Stores", "Supervisor"]
    },
    {
      name: "Store Issue Voucher (SIV)",
      getData: spec.getStoreIssueVoucherDocument,
      getPdf: spec.getStoreIssueVoucherPdf,
      params: { id: "siv_1" },
      missingParams: { id: "siv_missing" },
      allowed: ["Admin", "Management", "Finance", "Operations", "Procurement & Stores", "Supervisor", "Technician"]
    },
    {
      name: "Vehicle Dispatch Trip Sheet",
      getData: spec.getVehicleDispatchDocument,
      getPdf: spec.getVehicleDispatchPdf,
      params: { id: "vd_1" },
      missingParams: { id: "vd_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "Fleet & Facilities", "Technician"]
    },
    {
      name: "Maintenance Job Card",
      getData: spec.getMaintenanceRequestDocument,
      getPdf: spec.getMaintenanceRequestPdf,
      params: { id: "maint_1" },
      missingParams: { id: "maint_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "Fleet & Facilities"]
    },
    {
      name: "Fleet Compliance Report",
      getData: spec.getFleetComplianceReportDocument,
      getPdf: spec.getFleetComplianceReportPdf,
      params: {},
      missingParams: null,
      allowed: ["Admin", "Management", "Operations", "Fleet & Facilities"]
    },
    {
      name: "Pre-Dispatch PPE Checklist",
      getData: spec.getPpeChecklistDocument,
      getPdf: spec.getPpeChecklistPdf,
      params: { id: "ppe_1" },
      missingParams: { id: "ppe_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality", "Technician"]
    },
    {
      name: "Toolbox Talk Record",
      getData: spec.getToolboxTalkDocument,
      getPdf: spec.getToolboxTalkPdf,
      params: { id: "tbt_1" },
      missingParams: { id: "tbt_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"]
    },
    {
      name: "JSA Risk Assessment",
      getData: spec.getJsaRecordDocument,
      getPdf: spec.getJsaRecordPdf,
      params: { id: "jsa_1" },
      missingParams: { id: "jsa_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"]
    },
    {
      name: "Quality Inspection Certificate",
      getData: spec.getQualityInspectionDocument,
      getPdf: spec.getQualityInspectionPdf,
      params: { id: "qi_1" },
      missingParams: { id: "qi_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality"]
    },
    {
      name: "HSE Incident Report",
      getData: spec.getHseIncidentDocument,
      getPdf: spec.getHseIncidentPdf,
      params: { id: "inc_1" },
      missingParams: { id: "inc_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality", "Technician"]
    },
    {
      name: "Artisan Compliance Dossier",
      getData: spec.getArtisanComplianceDocument,
      getPdf: spec.getArtisanCompliancePdf,
      params: { userId: "tech1" },
      missingParams: { userId: "missing_user" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "HSE & Quality", "Human Resources", "Technician"]
    },
    {
      name: "Leave Request Record",
      getData: spec.getLeaveRequestDocument,
      getPdf: spec.getLeaveRequestPdf,
      params: { id: "lv_1" },
      missingParams: { id: "lv_missing" },
      allowed: ["Admin", "Management", "Operations", "Supervisor", "Human Resources", "Technician"]
    }
  ];

  for (const c of cases) {
    assert.equal(runParam(c.getData, db, undefined, c.params).statusCode, 403, `${c.name} unauthenticated JSON`);
    assert.equal(runParam(c.getPdf, db, "inactive", c.params).statusCode, 403, `${c.name} inactive PDF`);

    for (const role of ALL_12_ROLES) {
      const uid = actorFor[role];
      const expected = c.allowed.includes(role) ? 200 : 403;
      const dataRes = runParam(c.getData, db, uid, c.params);
      const pdfRes = runParam(c.getPdf, db, uid, c.params);
      assert.equal(dataRes.statusCode, expected, `${c.name} JSON for ${role}`);
      assert.equal(pdfRes.statusCode, expected, `${c.name} PDF for ${role}`);
      if (expected === 200) assertPdfSuccess(pdfRes);

      if (c.missingParams && expected === 403) {
        assert.equal(runParam(c.getPdf, db, uid, c.missingParams).statusCode, 403, `${c.name} must return 403 before 404 for ${role}`);
      }
      if (c.missingParams && expected === 200 && role !== "Technician") {
        assert.equal(runParam(c.getData, db, uid, c.missingParams).statusCode, 404, `${c.name} returns 404 for missing record on ${role}`);
      }
    }
  }
});

test("Technician self-scoping, sensitive field redaction, and anti-oracle artisan checks", () => {
  const db = specialistFixture();

  // tech2 cannot access any of tech1's records or probe non-existent artisan compliance userIds
  assert.equal(runParam(spec.getArtisanCompliancePdf, db, "tech2", { userId: "tech1" }).statusCode, 403);
  assert.equal(runParam(spec.getArtisanCompliancePdf, db, "tech2", { userId: "nobody_999" }).statusCode, 403);

  const scopedDocuments = [
    [spec.getStoreIssueVoucherDocument, spec.getStoreIssueVoucherPdf, "siv_1"],
    [spec.getVehicleDispatchDocument, spec.getVehicleDispatchPdf, "vd_1"],
    [spec.getPpeChecklistDocument, spec.getPpeChecklistPdf, "ppe_1"],
    [spec.getHseIncidentDocument, spec.getHseIncidentPdf, "inc_1"],
    [spec.getLeaveRequestDocument, spec.getLeaveRequestPdf, "lv_1"]
  ];
  for (const [getData, getPdf, id] of scopedDocuments) {
    for (const handler of [getData, getPdf]) {
      const denied = runParam(handler, db, "tech2", { id });
      const missing = runParam(handler, db, "tech2", { id: "missing" });
      assert.equal(denied.statusCode, 403);
      assert.equal(missing.statusCode, 403);
      assert.deepEqual(denied.body, missing.body);
    }
  }

  // SIV cost valuation stripped for Technician/Operations/Supervisor, shown for Finance/Procurement
  const sivTech = runParam(spec.getStoreIssueVoucherDocument, db, "tech1", { id: "siv_1" });
  assert.equal(sivTech.body.data.include_valuation, false);
  assert.equal("total_issue_value" in sivTech.body.data, false);
  assert.equal("unit_cost" in sivTech.body.data.items[0], false);

  const sivProc = runParam(spec.getStoreIssueVoucherDocument, db, "proc1", { id: "siv_1" });
  assert.equal(sivProc.body.data.include_valuation, true);
  assert.equal(sivProc.body.data.total_issue_value, 108);

  // Vehicle dispatch fuel cost stripped for Technician, shown for Fleet
  const vdTech = runParam(spec.getVehicleDispatchDocument, db, "tech1", { id: "vd_1" });
  assert.equal(vdTech.body.data.include_fuel_cost, false);
  assert.equal("cost_usd" in vdTech.body.data.fuel_logs[0], false);

  const vdFleet = runParam(spec.getVehicleDispatchDocument, db, "fleet1", { id: "vd_1" });
  assert.equal(vdFleet.body.data.include_fuel_cost, true);
  assert.equal(vdFleet.body.data.fuel_logs[0].cost_usd, 84);

  // Artisan compliance dossier never exposes PII/credentials/compensation
  const artHr = runParam(spec.getArtisanComplianceDocument, db, "hr1", { userId: "tech1" });
  const rawArtJson = JSON.stringify(artHr.body.data);
  for (const forbidden of ["secret-pin-hash", "secret-pw-hash", "0770000001", "123456789", "999"]) {
    assert.equal(rawArtJson.includes(forbidden), false, `Forbidden field value ${forbidden} leaked`);
  }

  // Leave medical_cert_ref stripped for Operations/Supervisor, included for self & HR
  const lvSup = runParam(spec.getLeaveRequestDocument, db, "sup1", { id: "lv_1" });
  assert.equal(lvSup.body.data.include_medical_ref, false);
  assert.equal("medical_cert_ref" in lvSup.body.data, false);

  const lvHr = runParam(spec.getLeaveRequestDocument, db, "hr1", { id: "lv_1" });
  assert.equal(lvHr.body.data.include_medical_ref, true);
  assert.equal(lvHr.body.data.medical_cert_ref, "CLINIC-MED-7741");

  const lvSelf = runParam(spec.getLeaveRequestDocument, db, "tech1", { id: "lv_1" });
  assert.equal(lvSelf.body.data.include_medical_ref, true);
});

test("Watermarks, XSS sanitization, and ignored ?password= query string", () => {
  const db = specialistFixture();

  // Optional ?password= must NEVER encrypt specialist PDFs
  const prPdf = runParam(spec.getPurchaseRequisitionPdf, db, "proc1", { id: "pr_1" }, { password: "leak" });
  assertPdfSuccess(prPdf, "purchase-requisition");
  const prText = prPdf.body.toString("latin1");
  assert.equal(prText.includes("/Encrypt"), false);
  assert.equal(prText.includes("<script>"), false);

  // Pending / failed / active / open records carry clear governance watermarks
  assert.match(runParam(spec.getPurchaseRequisitionPdf, db, "proc1", { id: "pr_draft" }).body.toString("latin1"), /PENDING APPROVAL/);
  assert.match(runParam(spec.getGoodsReceivedNotePdf, db, "proc1", { id: "grn_1" }).body.toString("latin1"), /WITH REJECTIONS/);
  assert.match(runParam(spec.getVehicleDispatchPdf, db, "fleet1", { id: "vd_active" }).body.toString("latin1"), /ACTIVE TRIP/);
  assert.match(runParam(spec.getPpeChecklistPdf, db, "hse1", { id: "ppe_fail" }).body.toString("latin1"), /FAILED \/ STOP WORK/);
  assert.match(runParam(spec.getHseIncidentPdf, db, "hse1", { id: "inc_1" }).body.toString("latin1"), /OPEN INVESTIGATION/);
  assert.match(runParam(spec.getLeaveRequestPdf, db, "hr1", { id: "lv_pend" }).body.toString("latin1"), /PENDING APPROVAL/);
});

test("Express documentsRouter mounts all 28 specialist data and PDF routes", () => {
  const paths = documentsRouter.stack
    .filter((layer) => layer.route)
    .map((layer) => layer.route.path);

  for (const expected of [
    "/document-data/procurement-requisitions/:id",
    "/document-data/supplier-pos/:id",
    "/document-data/goods-received-notes/:id",
    "/document-data/store-issue-vouchers/:id",
    "/document-data/vehicle-dispatches/:id",
    "/document-data/maintenance-requests/:id",
    "/document-data/fleet-compliance-report",
    "/document-data/ppe-checklists/:id",
    "/document-data/toolbox-talks/:id",
    "/document-data/jsa-records/:id",
    "/document-data/quality-inspections/:id",
    "/document-data/hse-incidents/:id",
    "/document-data/artisan-compliance/:userId",
    "/document-data/leave-requests/:id",
    "/documents/procurement-requisitions/:id.pdf",
    "/documents/supplier-pos/:id.pdf",
    "/documents/goods-received-notes/:id.pdf",
    "/documents/store-issue-vouchers/:id.pdf",
    "/documents/vehicle-dispatches/:id.pdf",
    "/documents/maintenance-requests/:id.pdf",
    "/documents/fleet-compliance-report.pdf",
    "/documents/ppe-checklists/:id.pdf",
    "/documents/toolbox-talks/:id.pdf",
    "/documents/jsa-records/:id.pdf",
    "/documents/quality-inspections/:id.pdf",
    "/documents/hse-incidents/:id.pdf",
    "/documents/artisan-compliance/:userId.pdf",
    "/documents/leave-requests/:id.pdf"
  ]) {
    assert.ok(paths.includes(expected), `Missing route: ${expected}`);
  }
});
