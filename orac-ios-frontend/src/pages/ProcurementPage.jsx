import { useRegisterTab } from "../lib/useRegisterTab.js";
import React, { useEffect, useState } from "react";
import { procurement, inventory, documents } from "../api/client.js";
import RegisterTable from "../components/RegisterTable.jsx";
import { itemsText } from "../listDownload.js";
import Modal from "../components/Modal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import TabNav from "../components/TabNav.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import Button from "../components/ui/Button.jsx";
import Badge from "../components/ui/Badge.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";
import Field from "../components/ui/Field.jsx";
import ReasonDialog from "../components/ui/ReasonDialog.jsx";
import { canReceiveSupplierOrder, openReceiptLines, buildReceiptPayload } from "../procurementReceipt.js";

const TABS = [
  { id: "overview", label: "Overview & Metrics" },
  { id: "prs", label: "Procurement Requests" },
  { id: "pos", label: "Supplier Purchase Orders" },
  { id: "grns", label: "Goods Received (GRN)" },
  { id: "sivs", label: "Store Issue (SIV)" },
  { id: "matching", label: "3-Way Match Audit" }
];

const MATCH_LINE_REASONS = {
  ITEM_NOT_ON_PO: "Item is missing from the purchase order.",
  PRICE_VARIANCE_EXCEEDED: "Billed price exceeds the allowed variance.",
  BILLED_EXCEEDS_RECEIVED_QUANTITY: "Billed quantity exceeds received quantity.",
  RECEIVED_EXCEEDS_PO_AUTHORIZATION: "Received quantity exceeds the ordered quantity.",
  PARTIAL_INVOICE_OMITTED_ITEM: "Received, not yet invoiced."
};

function formatCurrency(val) {
  const num = Number(val) || 0;
  return `USD $${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function ProcurementPage({ user }) {
  const [activeTab, setActiveTab] = useRegisterTab(TABS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  // Batch 5.1: in-page comment step. Cancel now cancels (the old prompt fell through to the action with empty comments).
  const [prDecision, setPrDecision] = useState(null);
  const [downloadingDoc, setDownloadingDoc] = useState("");

  async function handleDownloadDoc(type, id) {
    setDownloadingDoc(`${type}:${id}`);
    setError("");
    try {
      await documents.download(type, id);
    } catch (err) {
      setError(err.message);
    } finally {
      setDownloadingDoc("");
    }
  }

  // Data sets
  const [summary, setSummary] = useState(null);
  const [prs, setPrs] = useState([]);
  const [pos, setPos] = useState([]);
  const [grns, setGrns] = useState([]);
  const [grnsAvailable, setGrnsAvailable] = useState(false);
  const [sivs, setSivs] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [stockItems, setStockItems] = useState([]);

  // Modals state
  const [prModalOpen, setPrModalOpen] = useState(false);
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [grnModalOpen, setGrnModalOpen] = useState(false);
  const [sivModalOpen, setSivModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Forms state
  const [prForm, setPrForm] = useState({
    department: "Plant Maintenance",
    priority: "MEDIUM",
    justification: "",
    required_by_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
    items: [{ item_name: "", category: "Raw Materials", quantity: 1, unit_of_measure: "rolls", estimated_unit_cost: 0 }]
  });

  const [poForm, setPoForm] = useState({
    procurement_request_id: "",
    supplier_id: "",
    expected_delivery_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
    payment_terms: "Net 30",
    items: [{ item_code: "", description: "", quantity: 1, unit_price: 0, unit_of_measure: "rolls", tax_rate: 0 }]
  });

  const [grnForm, setGrnForm] = useState({
    supplier_po_id: "",
    delivery_note_ref: "",
    received_date: new Date().toISOString().slice(0, 10),
    items: []
  });

  const [sivForm, setSivForm] = useState({
    dispatch_card_id: "",
    technician_id: user?.id || "",
    requested_by: user?.name || "",
    purpose: "",
    items: [{ stock_item_id: "", quantity: 1 }]
  });

  const [matchForm, setMatchForm] = useState({
    supplier_po_id: "",
    grn_id: "",
    invoice_number: "",
    invoice_amount: "",
    items: [],
    invoice_date: new Date().toISOString().slice(0, 10),
    tolerance_percent: 0.0
  });

  const [matchResult, setMatchResult] = useState(null);
  const matchGrns = grns.filter((grn) => grn.supplier_po_id === matchForm.supplier_po_id);
  const matchReceipt = matchGrns.find((grn) => grn.id === matchForm.grn_id);
  const billedItems = matchForm.items.filter((item) =>
    item.quantity !== "" || item.unit_price !== "" || (item.extra && item.item_code.trim()));
  const hasMatchEvidence = Boolean(matchReceipt && matchForm.invoice_number.trim() && matchForm.invoice_amount !== ""
    && billedItems.length && billedItems.every((item) => item.item_code.trim() && item.quantity !== "" && item.unit_price !== ""));
  const matchStarted = Boolean(matchForm.supplier_po_id || matchForm.invoice_number || matchForm.invoice_amount !== "");

  const canApprove = ["Admin", "Management", "Procurement & Stores"].includes(user?.role);

  const [missingLists, setMissingLists] = useState([]);
  async function loadAll() {
    setLoading(true);
    setError("");
    try {
      const [sumRes, prsRes, posRes, grnsRes, sivsRes, supsRes, stocksRes] = await Promise.all([
        procurement.getSummary().catch(() => null),
        procurement.listRequests().catch(() => null),
        procurement.listSupplierPos().catch(() => null),
        procurement.listGrns().catch(() => null),
        procurement.listStoreIssueVouchers().catch(() => null),
        inventory.listSuppliers().catch(() => null),
        inventory.listStockItems().catch(() => null)
      ]);

      const lists = { prs: prsRes, pos: posRes, grns: grnsRes, sivs: sivsRes, suppliers: supsRes, inventory: stocksRes };
      setMissingLists(Object.keys(lists).filter(key => !Array.isArray(lists[key])));
      setSummary(sumRes);
      setPrs(Array.isArray(prsRes) ? prsRes : []);
      setPos(Array.isArray(posRes) ? posRes : []);
      setGrns(Array.isArray(grnsRes) ? grnsRes : []);
      setGrnsAvailable(Array.isArray(grnsRes));
      setSivs(Array.isArray(sivsRes) ? sivsRes : []);
      setSuppliers(Array.isArray(supsRes) ? supsRes : []);
      setStockItems(Array.isArray(stocksRes) ? stocksRes : []);
    } catch (err) {
      setError(err.message || "Failed to load procurement data");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  // Handlers for PR
  async function handleCreatePr(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await procurement.createRequest(prForm);
      setSuccessMsg("Procurement Request raised successfully.");
      setPrModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleApprovePr(id, action, comments = "") {
    setPrDecision(null);
    setError("");
    try {
      await procurement.approveRequest(id, action, comments);
      setSuccessMsg(`PR has been ${action}D.`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    }
  }

  // Handlers for PO
  async function handleCreatePo(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await procurement.createSupplierPo({
        ...poForm,
        procurement_request_id: poForm.procurement_request_id || undefined
      });
      setSuccessMsg("Supplier Purchase Order created and issued.");
      setPoModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  // Handlers for GRN
  function openGrnModalForPo(selectedPoId) {
    const po = pos.find((p) => p.id === selectedPoId);
    if (!canReceiveSupplierOrder(user?.role, po) || !grnsAvailable) return;
    setGrnForm({
      supplier_po_id: po.id,
      delivery_note_ref: "",
      received_date: new Date().toISOString().slice(0, 10),
      items: openReceiptLines(po, grns)
    });
    setGrnModalOpen(true);
  }

  async function handleReceiveGrn(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await procurement.receiveGrn(buildReceiptPayload(grnForm));
      setSuccessMsg("Goods Received Note recorded.");
      setGrnModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  // Handlers for SIV
  async function handleIssueSiv(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await procurement.issueStoreVoucher(sivForm);
      setSuccessMsg("Store Issue Voucher issued and stock deducted from stores ledger.");
      setSivModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  // Handlers for 3-Way Match
  function updateMatchForm(patch) {
    setMatchResult(null);
    setSuccessMsg("");
    setError("");
    setMatchForm((previous) => ({ ...previous, ...patch }));
  }

  function updateMatchItem(index, patch) {
    updateMatchForm({
      items: matchForm.items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item)
    });
  }

  async function handleRunMatch(e) {
    e.preventDefault();
    if (submitting) return;
    setError("");
    setSuccessMsg("");
    setMatchResult(null);
    if (!hasMatchEvidence) {
      setError("Choose the matching receipt and enter the invoice number, total, item code, quantity and unit price for each billed item.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await procurement.threeWayMatch({
        supplier_po_id: matchForm.supplier_po_id,
        grn_id: matchForm.grn_id,
        tolerance_percent: Number(matchForm.tolerance_percent) || 0.0,
        invoice: {
          invoice_number: matchForm.invoice_number.trim(),
          total_amount: Number(matchForm.invoice_amount),
          invoice_date: matchForm.invoice_date,
          currency: "USD",
          items: billedItems.map(({ item_code, quantity, unit_price }) => ({
            item_code: item_code.trim(),
            quantity: Number(quantity),
            unit_price: Number(unit_price)
          }))
        }
      });
      setMatchResult(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <PageLoadingSkeleton />;

  return (
    <div className="space-y-6 p-6">
      <PageHeaderBanner
        title="Supply Chain & Procurement Subsystem"
        subtitle="Manage the complete heavy industrial procurement lifecycle: PR intake, Supplier POs, Goods Received Notes (GRN), Store Issue Vouchers (SIV), and automated 3-Way Matching audits."
      />

      {error && <ErrorBanner message={error} />}
      {successMsg && (
        <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg flex justify-between items-center">
          <span>{successMsg}</span>
          <Button size="sm" variant="ghost" onClick={() => setSuccessMsg("")}>Dismiss</Button>
        </div>
      )}

      {(!summary || missingLists.length > 0) && <div role="status" className="flex flex-wrap items-center gap-3 text-orac-warning-text">
        {!summary && <span>Summary unavailable.</span>}
        {missingLists.length > 0 && <span>Could not load {missingLists.map(key => TABS.find(tab => tab.id === key)?.label || key).join(", ")}.</span>}
        <Button type="button" variant="secondary" onClick={loadAll}>Retry loading records</Button>
      </div>}
      <TabNav tabs={TABS} activeId={activeTab} onChange={setActiveTab} />

      <div role="tabpanel" aria-labelledby={`tab-${activeTab}`} className="space-y-6">
        {/* TAB 1: OVERVIEW */}
        {activeTab === "overview" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-4">
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Pending PRs</span>
                <p className="text-2xl font-bold text-amber-600 mt-1">{summary?.pending_prs ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Approved PRs</span>
                <p className="text-2xl font-bold text-emerald-600 mt-1">{summary?.approved_prs ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Active Supplier POs</span>
                <p className="text-2xl font-bold text-orac-blue mt-1">{summary?.active_pos ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">GRNs Logged</span>
                <p className="text-2xl font-bold text-gray-900 mt-1">{summary?.total_grns ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">Store Issues (SIV)</span>
                <p className="text-2xl font-bold text-gray-900 mt-1">{summary?.total_sivs ?? "—"}</p>
              </div>
              <div className="p-4 bg-white border border-gray-200 rounded-lg shadow-sm">
                <span className="text-xs font-semibold text-gray-500">PO Committed Spend</span>
                <p className="text-2xl font-bold text-emerald-700 mt-1">{summary?.po_committed_usd == null ? "—" : formatCurrency(summary.po_committed_usd)}</p>
              </div>
            </div>

            <div className="p-6 bg-white border border-gray-200 rounded-lg shadow-sm space-y-4">
              <SectionTitle title="Procurement Workflow Actions" />
              <div className="flex flex-wrap gap-3">
                <Button onClick={() => setPrModalOpen(true)}>+ Raise Procurement Request</Button>
                <Button variant="secondary" onClick={() => setPoModalOpen(true)}>+ Issue Supplier Purchase Order</Button>
                <Button variant="secondary" onClick={() => setSivModalOpen(true)}>+ Issue Store Voucher (SIV)</Button>
                <Button variant="outline" onClick={() => setActiveTab("matching")}>Run 3-Way Match Audit</Button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: PROCUREMENT REQUESTS (PR) */}
        {activeTab === "prs" && !missingLists.includes("prs") && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <SectionTitle title="Procurement Requests" />
              <Button onClick={() => setPrModalOpen(true)}>+ Raise New PR</Button>
            </div>

            <RegisterTable renderFromRow download="purchase-requests" downloadExtra={[{ title: "Items", value: (row) => itemsText(row.items) }]}
              data={prs}
              keyField="id"
              columns={[
                { key: "pr_number", title: "PR Number" },
                { key: "department", title: "Department" },
                { key: "priority", title: "Priority", render: (r) => <Badge variant={r.priority === "URGENT" ? "danger" : "warning"}>{r.priority}</Badge> },
                { key: "status", title: "Status", render: (r) => (
                  <Badge variant={r.status === "APPROVED" ? "success" : r.status === "REJECTED" ? "danger" : "default"}>
                    {r.status}
                  </Badge>
                )},
                { key: "total_estimated_amount", title: "Est. Total", render: (r) => formatCurrency(r.total_estimated_amount) },
                { key: "requested_by_name", title: "Requester" },
                { key: "required_by_date", title: "Required By" },
                { key: "actions", title: "Actions", render: (r) => (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="secondary" loading={downloadingDoc === `procurement_requisitions:${r.id}`} onClick={() => handleDownloadDoc("procurement_requisitions", r.id)}>PDF</Button>
                    {r.status === "PENDING_APPROVAL" && canApprove ? (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setPrDecision({ id: r.id, action: "APPROVE" })}>Approve</Button>
                        <Button size="sm" variant="ghost" onClick={() => setPrDecision({ id: r.id, action: "REJECT" })}>Reject</Button>
                      </>
                    ) : null}
                  </div>
                )}
              ]}
            />
          </div>
        )}

        {/* TAB 3: SUPPLIER PURCHASE ORDERS (PO) */}
        {activeTab === "pos" && !missingLists.includes("pos") && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <SectionTitle title="Supplier Purchase Orders" />
              <Button onClick={() => setPoModalOpen(true)}>+ Create Supplier PO</Button>
            </div>

            <RegisterTable renderFromRow download="supplier-orders" downloadExtra={[{ title: "Items", value: (row) => itemsText(row.items) }]}
              data={pos}
              keyField="id"
              columns={[
                { key: "po_number", title: "PO Number" },
                { key: "supplier_name", title: "Supplier" },
                { key: "payment_terms", title: "Terms" },
                { key: "status", title: "Status", render: (r) => <Badge variant={r.status === "RECEIVED" ? "success" : "default"}>{r.status}</Badge> },
                { key: "total_amount", title: "Total Amount", render: (r) => formatCurrency(r.total_amount) },
                { key: "expected_delivery_date", title: "Expected Delivery" },
                { key: "actions", title: "Actions", render: (r) => (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="secondary" loading={downloadingDoc === `supplier_pos:${r.id}`} onClick={() => handleDownloadDoc("supplier_pos", r.id)}>PDF</Button>
                    {canReceiveSupplierOrder(user?.role, r) ? (
                      grnsAvailable
                        ? <Button size="sm" onClick={() => openGrnModalForPo(r.id)}>Receive goods</Button>
                        : <span>Receipt history unavailable. Refresh before receiving goods.</span>
                    ) : r.status === "RECEIVED" ? <span className="text-xs text-emerald-600 font-medium">Fulfilled</span> : null}
                  </div>
                )}
              ]}
            />
          </div>
        )}

        {/* TAB 4: GOODS RECEIVED NOTES (GRN) */}
        {activeTab === "grns" && !missingLists.includes("grns") && (
          <div className="space-y-4">
            <SectionTitle title="Goods Received Notes (GRN)" />
            <RegisterTable renderFromRow download="goods-received" downloadExtra={[{ title: "Items", value: (row) => itemsText(row.items) }]}
              data={grns}
              keyField="id"
              columns={[
                { key: "grn_number", title: "GRN Number" },
                { key: "po_number", title: "Supplier PO" },
                { key: "supplier_name", title: "Supplier" },
                { key: "delivery_note_ref", title: "Delivery Ref" },
                { key: "received_date", title: "Received Date" },
                { key: "received_by_name", title: "Inspected By" },
                { key: "items_count", title: "Line Items", render: (r) => `${r.items?.length || 0} lines` },
                { key: "document", title: "Document", render: (r) => (
                  <Button size="sm" variant="secondary" loading={downloadingDoc === `goods_received_notes:${r.id}`} onClick={() => handleDownloadDoc("goods_received_notes", r.id)}>PDF</Button>
                )}
              ]}
            />
          </div>
        )}

        {/* TAB 5: STORE ISSUE VOUCHERS (SIV) */}
        {activeTab === "sivs" && !missingLists.includes("sivs") && (
          <div className="space-y-4">
            <div className="flex justify-between items-center">
              <SectionTitle title="Store Issue Vouchers (SIV)" />
              <Button onClick={() => setSivModalOpen(true)}>+ Issue Store Voucher</Button>
            </div>

            <RegisterTable renderFromRow download="store-issues"
              data={sivs}
              keyField="id"
              columns={[
                { key: "siv_number", title: "SIV Number" },
                { key: "purpose", title: "Purpose / Job Reference" },
                { key: "requested_by", title: "Requested By" },
                { key: "issued_by_name", title: "Storekeeper" },
                { key: "created_at", title: "Issue Date", render: (r) => r.created_at?.slice(0, 10) },
                { key: "items_summary", title: "Items Issued", render: (r) => (
                  <span className="text-xs text-gray-700">
                    {r.items?.map((it) => `${it.item_code} (${it.quantity_issued})`).join(", ")}
                  </span>
                )},
                { key: "document", title: "Document", render: (r) => (
                  <Button size="sm" variant="secondary" loading={downloadingDoc === `store_issue_vouchers:${r.id}`} onClick={() => handleDownloadDoc("store_issue_vouchers", r.id)}>PDF</Button>
                )}
              ]}
            />
          </div>
        )}

        {/* TAB 6: 3-WAY MATCHING AUDIT */}
        {activeTab === "matching" && (
          <div className="space-y-6">
            <SectionTitle title="Three-Way Matching Fraud Prevention Audit" />
            <div className="p-6 bg-white border border-gray-200 rounded-lg shadow-sm space-y-4">
              <p className="text-sm text-gray-600">
                Compare the supplier invoice with the purchase order and the selected goods receipt. Payment approval is a separate step.
              </p>

              <form onSubmit={handleRunMatch}>
                <fieldset disabled={submitting} className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label htmlFor="match-po" className="block text-xs font-semibold text-gray-700 mb-1">Select Supplier PO</label>
                  <select
                    id="match-po"
                    className="w-full border border-gray-300 rounded-lg p-2 text-sm"
                    value={matchForm.supplier_po_id}
                    onChange={(e) => {
                      const po = pos.find((order) => order.id === e.target.value);
                      updateMatchForm({
                        supplier_po_id: e.target.value,
                        grn_id: "",
                        items: (po?.items ?? []).map(({ item_code, description, quantity, unit_price }) => ({
                          item_code, description, ordered_quantity: quantity, ordered_unit_price: unit_price,
                          quantity: "", unit_price: ""
                        }))
                      });
                    }}
                    required
                  >
                    <option value="">-- Choose Supplier PO --</option>
                    {pos.map((p) => (
                      <option key={p.id} value={p.id}>{p.po_number} — {p.supplier_name} ({formatCurrency(p.total_amount)})</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="match-grn" className="block text-xs font-semibold text-gray-700 mb-1">Select GRN</label>
                  <select
                    id="match-grn"
                    className="w-full border border-gray-300 rounded-lg p-2 text-sm"
                    value={matchForm.grn_id}
                    onChange={(e) => updateMatchForm({ grn_id: e.target.value })}
                    disabled={!matchGrns.length}
                    required
                  >
                    <option value="">-- Choose GRN --</option>
                    {matchGrns.map((g) => (
                      <option key={g.id} value={g.id}>{g.grn_number} — {g.supplier_name} ({g.delivery_note_ref})</option>
                    ))}
                  </select>
                  {matchForm.supplier_po_id && !matchGrns.length && (
                    <p className="mt-1 text-ux-secondary text-orac-text-secondary">No goods receipt is available for this order.</p>
                  )}
                </div>

                <div>
                  <label htmlFor="match-invoice-number" className="block text-xs font-semibold text-gray-700 mb-1">Supplier Invoice Number</label>
                  <input
                    id="match-invoice-number"
                    type="text"
                    className="w-full border border-gray-300 rounded-lg p-2 text-sm"
                    placeholder="e.g. INV-DUNLOP-8821"
                    value={matchForm.invoice_number}
                    onChange={(e) => updateMatchForm({ invoice_number: e.target.value })}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="match-invoice-total" className="block text-xs font-semibold text-gray-700 mb-1">Supplier invoice total (USD)</label>
                  <input
                    id="match-invoice-total"
                    type="number"
                    min="0"
                    step="0.01"
                    className="w-full border border-gray-300 rounded-lg p-2 text-sm"
                    value={matchForm.invoice_amount}
                    onChange={(e) => updateMatchForm({ invoice_amount: e.target.value })}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="match-tolerance" className="block text-xs font-semibold text-gray-700 mb-1">Allowed Variance Tolerance (%)</label>
                  <input
                    id="match-tolerance"
                    type="number"
                    min="0"
                    step="0.1"
                    className="w-full border border-gray-300 rounded-lg p-2 text-sm"
                    value={matchForm.tolerance_percent}
                    onChange={(e) => updateMatchForm({ tolerance_percent: e.target.value })}
                  />
                </div>

                {matchForm.items.length > 0 && (
                  <div className="space-y-2 md:col-span-2">
                    <h3 className="font-semibold">Invoice lines</h3>
                    <p className="text-ux-secondary text-orac-text-secondary">
                      Copy the quantity and unit price from the invoice. Leave both fields blank for items the supplier did not bill.
                    </p>
                    {matchForm.items.map((item, index) => (
                      <div key={index} className="grid gap-3 rounded-lg border border-orac-border p-3 sm:grid-cols-2">
                        {item.extra ? (
                          <label className="text-ux-secondary text-orac-text-primary sm:col-span-2">
                            Additional invoice item code
                            <input
                              value={item.item_code}
                              className="orac-control mt-1 block w-full rounded-lg border border-orac-border p-2"
                              onChange={(e) => updateMatchItem(index, { item_code: e.target.value })}
                            />
                          </label>
                        ) : (
                        <div className="sm:col-span-2">
                          <p className="font-semibold">{item.description || item.item_code} · {item.item_code}</p>
                          <p className="text-ux-secondary text-orac-text-secondary">
                            Ordered {item.ordered_quantity} at {formatCurrency(item.ordered_unit_price)}
                            {matchReceipt && ` · Received ${(matchReceipt.items ?? []).reduce((count, line) =>
                              line.item_code === item.item_code ? count + Number(line.received_quantity || 0) : count, 0)}`}
                          </p>
                        </div>
                        )}
                        {[["quantity", "Billed quantity"], ["unit_price", "Billed unit price (USD)"]].map(([field, label]) => (
                          <label key={field} className="text-ux-secondary text-orac-text-primary">
                            {label}
                            <input
                              aria-label={`${label} for ${item.item_code || `additional item ${index + 1}`}`}
                              type="number"
                              min="0"
                              step="any"
                              value={item[field]}
                              className="orac-control mt-1 block w-full rounded-lg border border-orac-border p-2"
                              onChange={(e) => updateMatchItem(index, { [field]: e.target.value })}
                            />
                          </label>
                        ))}
                      </div>
                    ))}
                    <Button type="button" variant="secondary" onClick={() => updateMatchForm({
                      items: [...matchForm.items, { item_code: "", quantity: "", unit_price: "", extra: true }]
                    })}>
                      Add invoice item
                    </Button>
                  </div>
                )}

                <div className="flex items-end md:col-span-2">
                  <Button type="submit" disabled={submitting || !hasMatchEvidence}>
                    {submitting ? "Checking..." : "Check invoice match"}
                  </Button>
                </div>
                </fieldset>
              </form>
            </div>

            {!matchResult && !submitting && (
              <p role="status" className="text-ux-secondary text-orac-text-secondary">
                {matchStarted && !hasMatchEvidence
                  ? "Cannot compare yet. Choose a goods receipt and enter the invoice number, total, and both quantity and unit price for each billed item."
                  : "Not checked. Run the check once the order, receipt and invoice figures are ready."}
              </p>
            )}
            {matchResult && (
              <div className={`p-6 border rounded-lg shadow-sm space-y-4 ${matchResult.is_match ? "bg-emerald-50 border-emerald-300" : "bg-red-50 border-red-300"}`}>
                <div className="flex justify-between items-center">
                  <h3 className={`text-lg font-bold ${matchResult.is_match ? "text-emerald-900" : "text-red-900"}`}>
                    {matchResult.is_match ? "Invoice match passed on entered figures" : "Invoice discrepancies found"}
                  </h3>
                  <Badge variant={matchResult.is_match ? "success" : "danger"}>
                    {matchResult.is_match ? "Passed" : "Needs review"}
                  </Badge>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                  <div>
                    <span className="text-xs text-gray-500">PO value for billed items</span>
                    <p className="font-semibold">{formatCurrency(matchResult.summary.po_subtotal)}</p>
                  </div>
                  <div>
                    <span className="text-xs text-gray-500">Declared invoice total</span>
                    <p className="font-semibold">{formatCurrency(matchResult.summary.invoice_total)}</p>
                  </div>
                  <div>
                    <span className="text-xs text-gray-500">Sum of invoice lines</span>
                    <p className="font-semibold">{formatCurrency(matchResult.summary.invoice_subtotal)}</p>
                  </div>
                  <div>
                    <span className="text-xs text-gray-500">Received value for billed items</span>
                    <p className="font-semibold">{formatCurrency(matchResult.summary.grn_verified_value)}</p>
                  </div>
                </div>

                {matchResult.line_analysis?.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-ux-secondary">
                      <caption className="pb-2 text-left font-semibold">Invoice line comparison</caption>
                      <thead>
                        <tr>
                          {["Item", "Ordered", "Received", "Billed", "Result"].map((label) => (
                            <th key={label} scope="col" className="p-2">{label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {matchResult.line_analysis.map((line) => (
                          <tr key={line.item_code} className="border-t border-orac-border-default">
                            <th scope="row" className="p-2">{line.item_code}</th>
                            <td className="p-2">{line.po_qty}</td>
                            <td className="p-2">{line.grn_received_qty}</td>
                            <td className="p-2">{line.invoice_billed_qty}</td>
                            <td className="p-2">{line.reasons?.length
                              ? line.reasons.map((reason) => MATCH_LINE_REASONS[reason] || "Review this line.").join(" ")
                              : "No line variance found."}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {matchResult.discrepancies?.length > 0 && (
                  <div className="mt-4 p-4 bg-white border border-red-200 rounded-lg">
                    <h4 className="text-sm font-semibold text-red-800 mb-2">Audit Discrepancies Detected:</h4>
                    <ul className="list-disc list-inside text-xs text-red-700 space-y-1">
                      {matchResult.discrepancies.map((d, i) => (
                        <li key={i}>{typeof d === "string" ? d : JSON.stringify(d)}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* MODAL: RAISE PR */}
      <Modal isOpen={prModalOpen} onClose={() => setPrModalOpen(false)} title="Raise Procurement Request (PR)">
        <form onSubmit={handleCreatePr} className="space-y-4">
          <div>
            <label htmlFor="proc-department" className="block text-xs font-semibold text-gray-700 mb-1">Department</label>
            <input id="proc-department"
              type="text"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={prForm.department}
              onChange={(e) => setPrForm({ ...prForm, department: e.target.value })}
              required
            />
          </div>

          <fieldset>
            <legend className="text-ux-label font-medium">Priority</legend>
            <div className="flex flex-wrap gap-3">
              {["Low", "Medium", "High", "Urgent"].map((label) => (
                <label key={label} className="inline-flex min-h-11 items-center gap-2 text-ux-secondary">
                  <input type="radio" name="procurement-priority" value={label.toUpperCase()}
                    checked={prForm.priority === label.toUpperCase()}
                    onChange={(event) => setPrForm({ ...prForm, priority: event.target.value })} />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          <Field id="procurement-justification" label="Justification" hint="State what the request supports and why the items are needed.">
            <textarea
              id="procurement-justification"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              rows={2}
              value={prForm.justification}
              onChange={(e) => setPrForm({ ...prForm, justification: e.target.value })}
              required
            />
          </Field>

          <Field id="procurement-required-by" label="Required by" hint="Choose the date by which the items need to be available.">
            <input
              id="procurement-required-by"
              type="date"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={prForm.required_by_date}
              onChange={(e) => setPrForm({ ...prForm, required_by_date: e.target.value })}
              required
            />
          </Field>

          <div>
            <p id="proc-item-details-heading" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Item Details</p>
            <div role="group" aria-labelledby="proc-item-details-heading" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label className="block space-y-1 text-ux-secondary font-semibold text-orac-text-primary sm:col-span-2">
                <span>Item name</span>
                <input id="proc-item-details"
                type="text"
                placeholder="Item name"
                className="w-full min-h-[44px] border border-gray-300 rounded-lg p-2 text-sm"
                value={prForm.items[0].item_name}
                onChange={(e) => {
                  const items = [...prForm.items];
                  items[0].item_name = e.target.value;
                  setPrForm({ ...prForm, items });
                }}
                required
              />
              </label>
              <label className="block space-y-1 text-ux-secondary font-semibold text-orac-text-primary">
                <span>Quantity</span>
                <input
                type="number"
                placeholder="Qty"
                className="w-full min-h-[44px] border border-gray-300 rounded-lg p-2 text-sm"
                value={prForm.items[0].quantity}
                onChange={(e) => {
                  const items = [...prForm.items];
                  items[0].quantity = Number(e.target.value);
                  setPrForm({ ...prForm, items });
                }}
                required
              />
              </label>
              <label className="block space-y-1 text-ux-secondary font-semibold text-orac-text-primary sm:col-span-2">
                <span>Estimated unit cost (USD)</span>
                <input
                type="number"
                step="0.01"
                placeholder="Est. Unit Cost (USD)"
                className="w-full min-h-[44px] border border-gray-300 rounded-lg p-2 text-sm"
                value={prForm.items[0].estimated_unit_cost}
                onChange={(e) => {
                  const items = [...prForm.items];
                  items[0].estimated_unit_cost = Number(e.target.value);
                  setPrForm({ ...prForm, items });
                }}
                required
              />
              </label>
              <label className="block space-y-1 text-ux-secondary font-semibold text-orac-text-primary">
                <span>Unit of measure</span>
                <input
                type="text"
                placeholder="Unit (e.g. rolls)"
                className="w-full min-h-[44px] border border-gray-300 rounded-lg p-2 text-sm"
                value={prForm.items[0].unit_of_measure}
                onChange={(e) => {
                  const items = [...prForm.items];
                  items[0].unit_of_measure = e.target.value;
                  setPrForm({ ...prForm, items });
                }}
                required
              />
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setPrModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>Submit PR</Button>
          </div>
        </form>
      </Modal>

      {/* MODAL: CREATE PO */}
      <Modal isOpen={poModalOpen} onClose={() => setPoModalOpen(false)} title="Issue Supplier Purchase Order">
        <form onSubmit={handleCreatePo} className="space-y-4">
          <div>
            <label htmlFor="proc-select-supplier" className="block text-xs font-semibold text-gray-700 mb-1">Select Supplier</label>
            <select id="proc-select-supplier"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={poForm.supplier_id}
              onChange={(e) => setPoForm({ ...poForm, supplier_id: e.target.value })}
              required
            >
              <option value="">-- Choose Supplier --</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="proc-link-to-approved-pr-opti" className="block text-xs font-semibold text-gray-700 mb-1">Link to Approved PR (Optional)</label>
            <select id="proc-link-to-approved-pr-opti"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={poForm.procurement_request_id}
              onChange={(e) => setPoForm({ ...poForm, procurement_request_id: e.target.value })}
            >
              <option value="">-- None (Standalone PO) --</option>
              {prs.filter((p) => p.status === "APPROVED").map((p) => (
                <option key={p.id} value={p.id}>{p.pr_number} — {p.department} ({formatCurrency(p.total_estimated_amount)})</option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="proc-payment-terms" className="block text-xs font-semibold text-gray-700 mb-1">Payment Terms</label>
              <input id="proc-payment-terms"
                type="text"
                className="w-full border border-gray-300 rounded-lg p-2 text-sm"
                value={poForm.payment_terms}
                onChange={(e) => setPoForm({ ...poForm, payment_terms: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="proc-expected-delivery" className="block text-xs font-semibold text-gray-700 mb-1">Expected Delivery</label>
              <input id="proc-expected-delivery"
                type="date"
                className="w-full border border-gray-300 rounded-lg p-2 text-sm"
                value={poForm.expected_delivery_date}
                onChange={(e) => setPoForm({ ...poForm, expected_delivery_date: e.target.value })}
                required
              />
            </div>
          </div>

          <div>
            <label htmlFor="proc-line-item" className="block text-xs font-semibold text-gray-700 mb-1">Line Item</label>
            <div className="grid grid-cols-2 gap-2">
              <input id="proc-line-item"
                type="text"
                placeholder="Item Code (e.g. RL-60)"
                className="border border-gray-300 rounded-lg p-2 text-sm"
                value={poForm.items[0].item_code}
                onChange={(e) => {
                  const items = [...poForm.items];
                  items[0].item_code = e.target.value;
                  setPoForm({ ...poForm, items });
                }}
                required
              />
              <input
                type="text"
                placeholder="Description"
                className="border border-gray-300 rounded-lg p-2 text-sm"
                value={poForm.items[0].description}
                onChange={(e) => {
                  const items = [...poForm.items];
                  items[0].description = e.target.value;
                  setPoForm({ ...poForm, items });
                }}
                required
              />
              <input
                type="number"
                placeholder="Quantity"
                className="border border-gray-300 rounded-lg p-2 text-sm"
                value={poForm.items[0].quantity}
                onChange={(e) => {
                  const items = [...poForm.items];
                  items[0].quantity = Number(e.target.value);
                  setPoForm({ ...poForm, items });
                }}
                required
              />
              <input
                type="number"
                step="0.01"
                placeholder="Unit Price USD"
                className="border border-gray-300 rounded-lg p-2 text-sm"
                value={poForm.items[0].unit_price}
                onChange={(e) => {
                  const items = [...poForm.items];
                  items[0].unit_price = Number(e.target.value);
                  setPoForm({ ...poForm, items });
                }}
                required
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setPoModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>Issue PO</Button>
          </div>
        </form>
      </Modal>

      {/* MODAL: RECEIVE GRN */}
      <Modal isOpen={grnModalOpen} onClose={() => setGrnModalOpen(false)} title="Receive Goods Note (GRN)">
        <form onSubmit={handleReceiveGrn} className="space-y-4">
          <div>
            <label htmlFor="proc-delivery-document-refere" className="block text-xs font-semibold text-gray-700 mb-1">Delivery Document Reference</label>
            <input id="proc-delivery-document-refere"
              type="text"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={grnForm.delivery_note_ref}
              onChange={(e) => setGrnForm({ ...grnForm, delivery_note_ref: e.target.value })}
              required
            />
          </div>

          <div>
            <label htmlFor="proc-received-date" className="block text-xs font-semibold text-gray-700 mb-1">Received Date</label>
            <input id="proc-received-date"
              type="date"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={grnForm.received_date}
              onChange={(e) => setGrnForm({ ...grnForm, received_date: e.target.value })}
              required
            />
          </div>

          {grnForm.items.map((it, idx) => (
            <div key={idx} className="p-3 bg-gray-50 border border-gray-200 rounded-lg space-y-2">
              <span className="text-xs font-bold text-gray-800">Item: {it.item_code} · Outstanding: {it.remaining}</span>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="proc-accepted-qty" className="block text-xs text-gray-600">Accepted Qty</label>
                  <input id="proc-accepted-qty"
                    type="number"
                    className="w-full border border-gray-300 rounded p-1 text-sm"
                    min="0"
                    max={it.remaining}
                    step="any"
                    value={it.received_quantity}
                    onChange={(e) => {
                      const items = [...grnForm.items];
                      items[idx].received_quantity = Number(e.target.value);
                      setGrnForm({ ...grnForm, items });
                    }}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="proc-rejected-qty" className="block text-xs text-gray-600">Rejected Qty</label>
                  <input id="proc-rejected-qty"
                    type="number"
                    className="w-full border border-gray-300 rounded p-1 text-sm"
                    min="0"
                    step="any"
                    value={it.rejected_quantity}
                    onChange={(e) => {
                      const items = [...grnForm.items];
                      items[idx].rejected_quantity = Number(e.target.value);
                      setGrnForm({ ...grnForm, items });
                    }}
                  />
                </div>
              </div>
            </div>
          ))}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setGrnModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>Accept & Update Inventory</Button>
          </div>
        </form>
      </Modal>

      {/* MODAL: ISSUE SIV */}
      <Modal isOpen={sivModalOpen} onClose={() => setSivModalOpen(false)} title="Issue Store Voucher (SIV)">
        <form onSubmit={handleIssueSiv} className="space-y-4">
          <div>
            <label htmlFor="proc-purpose-service-job" className="block text-xs font-semibold text-gray-700 mb-1">Purpose / Service Job</label>
            <input id="proc-purpose-service-job"
              type="text"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={sivForm.purpose}
              onChange={(e) => setSivForm({ ...sivForm, purpose: e.target.value })}
              required
            />
          </div>

          <div>
            <label htmlFor="proc-requested-by" className="block text-xs font-semibold text-gray-700 mb-1">Requested By</label>
            <input id="proc-requested-by"
              type="text"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={sivForm.requested_by}
              onChange={(e) => setSivForm({ ...sivForm, requested_by: e.target.value })}
              required
            />
          </div>

          <div>
            <label htmlFor="proc-select-stock-item-to-iss" className="block text-xs font-semibold text-gray-700 mb-1">Select Stock Item to Issue</label>
            <select id="proc-select-stock-item-to-iss"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={sivForm.items[0].stock_item_id}
              onChange={(e) => {
                const items = [...sivForm.items];
                items[0].stock_item_id = e.target.value;
                setSivForm({ ...sivForm, items });
              }}
              required
            >
              <option value="">-- Choose Stock Item --</option>
              {stockItems.map((si) => (
                <option key={si.id} value={si.id}>
                  {si.item_name} ({si.item_code}) — On Hand: {si.quantity_on_hand} {si.unit_of_measure}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="proc-quantity-to-issue" className="block text-xs font-semibold text-gray-700 mb-1">Quantity to Issue</label>
            <input id="proc-quantity-to-issue"
              type="number"
              min="1"
              className="w-full border border-gray-300 rounded-lg p-2 text-sm"
              value={sivForm.items[0].quantity}
              onChange={(e) => {
                const items = [...sivForm.items];
                items[0].quantity = Number(e.target.value);
                setSivForm({ ...sivForm, items });
              }}
              required
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setSivModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={submitting}>Issue from Stores</Button>
          </div>
        </form>
      </Modal>
      <ReasonDialog isOpen={Boolean(prDecision)} title={prDecision?.action === "REJECT" ? "Reject procurement request" : "Approve procurement request"}
        label={prDecision?.action === "REJECT" ? "Reason for rejecting" : "Comments (optional)"} required={prDecision?.action === "REJECT"}
        confirmText={prDecision?.action === "REJECT" ? "Reject request" : "Approve request"} tone={prDecision?.action === "REJECT" ? "danger" : "primary"}
        onCancel={() => setPrDecision(null)} onConfirm={(comments) => handleApprovePr(prDecision.id, prDecision.action, comments)} />
    </div>
  );
}