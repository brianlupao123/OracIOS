import AssetRegister from "../components/AssetRegister.jsx";
import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { collections, inventory } from "../api/client.js";
import { canAccessRoute } from "../accessPolicy.js";
import {
  isSupplierReceipt, receiptFields, movementProblem, keyForPayload, clearAttempt,
  referenceLinkTarget, reconciliationText
} from "../inventoryModel.js";
import DataTable from "../components/DataTable.jsx";
import DownloadListButton from "../components/DownloadListButton.jsx";
import AttentionBand from "../components/AttentionBand.jsx";
import Modal from "../components/Modal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import TabNav from "../components/TabNav.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import { ICONS } from "../components/icons.jsx";
import Button from "../components/ui/Button.jsx";
import Badge from "../components/ui/Badge.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";

// Business wording for the ledger. reference_type (what the movement was
// for) wins over the raw in/out/adjustment category when present.
const MOVEMENT_LABELS = { in: "Receipt", out: "Issue / use", adjustment: "Correction" };
const REFERENCE_LABELS = {
  supplier: "Supplier receipt",
  // purchase_orders in ORAC are CLIENT purchase orders, so this is a reference, never supplier purchase evidence.
  purchase_order: "Client PO reference",
  dispatch_card: "Service dispatch issue",
  material_usage: "Service dispatch use",
  direct_sale: "Direct sale issue",
  return: "Return to stock",
  scrap: "Scrap / write-off",
  opening_balance: "Opening balance"
};
function movementLabel(m) {
  return REFERENCE_LABELS[m.reference_type] || MOVEMENT_LABELS[m.movement_type] || "Movement";
}

// The same details as the tables. Unit costs are left out of the file.
const of = (key) => (row) => row[key];
const STOCK_COLUMNS = [
  { title: "Item code", value: of("item_code") }, { title: "Item", value: of("item_name") }, { title: "On hand", value: of("quantity_on_hand") },
  { title: "Unit", value: of("unit_of_measure") }, { title: "Reorder level", value: of("reorder_level") }, { title: "Location", value: of("location") },
  { title: "Status", value: (row) => (row.quantity_on_hand <= row.reorder_level ? "Reorder now" : "OK") }
];
const SUPPLIER_COLUMNS = [
  { title: "Supplier", value: of("name") }, { title: "Contact", value: of("contact_person") }, { title: "Email", value: of("email") }, { title: "Lead time (days)", value: of("lead_time_days") }
];

export default function InventoryPage({ user }) {
  const [items, setItems] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const seesAssets = ["Admin","Management","Procurement & Stores"].includes(user?.role);
  const [activeTab, setActiveTab] = useState("stock");
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [showMovementForm, setShowMovementForm] = useState(false);
  
  const [form, setForm] = useState({ stock_item_id: "", movement_type: "in", quantity: "", reason: "", category: "", supplier_id: "", source_document_ref: "", override_negative: false });
  const [submitting, setSubmitting] = useState(false);
  // Same payload => same duplicate-submission key, so a double click or a retry is ONE movement on the server.
  const attempt = useRef({ signature: null, key: null });
  const [recon, setRecon] = useState({ loading: false, error: "", data: null });

  const [itemModal, setItemModal] = useState({ open: false, data: null });
  const [supplierModal, setSupplierModal] = useState({ open: false, data: null });
  const [movementError, setMovementError] = useState("");
  const movementErrorRef = useRef(null);
  const [itemModalError, setItemModalError] = useState("");
  const [supplierModalError, setSupplierModalError] = useState("");
  const [historyModal, setHistoryModal] = useState({ open: false, item: null, movements: [], loading: false, error: "" });

  const canManage = ["Admin", "Management", "Operations"].includes(user.role);
  const seesLedger = canManage || user.role === "Procurement & Stores"; // suppliers, values and movement history

  async function load() {
    setLoading(true);
    setError("");
    try {
      // Sales may see what is in stock. Suppliers, history and changes belong to the people who manage it.
      const [itemsData, suppliersData] = await Promise.all(seesLedger
        ? [inventory.listStockItems(), inventory.listSuppliers()]
        : [collections.list("stock_items"), []]);
      setItems(itemsData);
      setSuppliers(suppliersData);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function loadReconciliation() {
    setRecon((r) => ({ ...r, loading: true, error: "" }));
    try {
      const data = await inventory.reconciliation();
      setRecon({ loading: false, error: "", data });
    } catch (err) {
      setRecon({ loading: false, error: err.message, data: null });
    }
  }

  useEffect(() => { if (activeTab === "reconciliation") loadReconciliation(); }, [activeTab]);

  // A refused movement is explained next to the form that was submitted and takes focus,
  // so it is not left at the top of the page, out of sight and unannounced.
  useEffect(() => { if (movementError) movementErrorRef.current?.focus(); }, [movementError]);

  async function handleMovement(e) {
    e.preventDefault();
    if (submitting) return;
    setError("");
    setMovementError("");
    const problem = movementProblem(form);
    if (problem) { setMovementError(problem); return; }
    setSubmitting(true);
    try {
      const payload = {
        stock_item_id: form.stock_item_id,
        movement_type: form.movement_type,
        quantity: Number(form.quantity),
        reason: form.reason,
        // Optional business category (return / scrap). Omitted when blank so
        // ordinary receipts, issues and corrections are sent exactly as before.
        ...(form.category ? { reference_type: form.category } : {}),
        // A receipt names its supplier and source document; other movements add nothing here.
        ...receiptFields(form),
        // Only meaningful when movement_type is "out" or a negative "adjustment", and only
        // Admin/Operations are permitted to use it; the backend re-checks role and always
        // has final say (see inventoryController.recordStockMovement).
        override_negative: form.override_negative
      };
      await inventory.recordMovement({ ...payload, idempotency_key: keyForPayload(attempt.current, payload) });
      clearAttempt(attempt.current);
      setForm({ stock_item_id: "", movement_type: "in", quantity: "", reason: "", category: "", supplier_id: "", source_document_ref: "", override_negative: false });
      await load();
    } catch (err) {
      // Gracefully show negative stock blocks from backend. The attempt key is kept, so retrying the
      // identical request cannot create a second movement if the first one actually succeeded.
      setMovementError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function openHistory(item) {
    setHistoryModal({ open: true, item, movements: [], loading: true, error: "" });
    try {
      const result = await inventory.itemMovements(item.id);
      setHistoryModal({ open: true, item: result.stock_item || item, movements: result.movements || [], loading: false, error: "" });
    } catch (err) {
      setHistoryModal({ open: true, item, movements: [], loading: false, error: err.message });
    }
  }

  async function handleItemSave(e) {
    e.preventDefault();
    setItemModalError("");
    const formData = new FormData(e.target);
    const payload = Object.fromEntries(formData.entries());
    payload.quantity_on_hand = Number(payload.quantity_on_hand || 0);
    payload.reorder_level = Number(payload.reorder_level || 0);
    payload.unit_cost = Number(payload.unit_cost || 0);

    try {
      if (itemModal.data?.id) {
        await inventory.updateStockItem(itemModal.data.id, payload);
      } else {
        await inventory.createStockItem(payload);
      }
      setItemModal({ open: false, data: null });
      load();
    } catch (err) {
      setItemModalError("Error saving item: " + err.message);
    }
  }

  async function handleSupplierSave(e) {
    e.preventDefault();
    setSupplierModalError("");
    const formData = new FormData(e.target);
    const payload = Object.fromEntries(formData.entries());
    payload.lead_time_days = Number(payload.lead_time_days || 0);

    try {
      if (supplierModal.data?.id) {
        await inventory.updateSupplier(supplierModal.data.id, payload);
      } else {
        await inventory.createSupplier(payload);
      }
      setSupplierModal({ open: false, data: null });
      load();
    } catch (err) {
      setSupplierModalError("Error saving supplier: " + err.message);
    }
  }

  const lowStockCount = items.filter((i) => i.quantity_on_hand <= i.reorder_level).length;
  const totalValue = items.reduce((sum, i) => sum + (i.quantity_on_hand * Number(i.unit_cost || 0)), 0);
  const visibleItems = lowStockOnly ? items.filter((i) => i.quantity_on_hand <= i.reorder_level) : items;

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {/* Header */}
      <PageHeaderBanner
        eyebrow="Materials control"
        title="Inventory management"
        subtitle={seesLedger ? "Track stock levels, record movements, and manage suppliers." : "See what is in stock and what is running low."}
        iconPath={ICONS.inventory}
        meta={[`${items.length} items`, ...(seesLedger ? [`${suppliers.length} suppliers`] : [])]}
      />
      <AttentionBand
        items={[
          { label: "Total items", value: items.length, iconPath: ICONS.inventory },
          {
            label: "Low stock alerts",
            value: lowStockCount,
            iconPath: ICONS.warning,
            attention: lowStockCount > 0,
          },
          ...(seesLedger ? [{
            label: "Total value on hand",
            value: `$${totalValue.toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
            iconPath: ICONS.money,
          }] : []),
        ]}
      />

      {error && <ErrorBanner message={error} />}

      {/* Tabs */}
      <TabNav
        tabs={[
          ...(seesAssets ? [{id:"assets",label:"Assets"}] : []),
          { id: "stock", label: "Stock & movements" },
          ...(seesLedger ? [{ id: "suppliers", label: "Suppliers" }] : []),
          ...(canManage ? [{ id: "reconciliation", label: "Reconciliation" }] : []),
        ]}
        activeId={activeTab}
        onChange={setActiveTab}
        label="Inventory sections"
      />

      <div role="tabpanel" id={`panel-${activeTab}`} aria-labelledby={`tab-${activeTab}`} tabIndex={-1}>
        {activeTab === "assets" && seesAssets && <AssetRegister user={user}/>}
        {/* STOCK TAB */}
        {activeTab === "stock" && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <label className="flex items-center gap-2 text-ux-body font-medium text-orac-text-secondary">
                <input
                  type="checkbox"
                  checked={lowStockOnly}
                  onChange={(e) => setLowStockOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-orac-border-strong text-orac-accent focus:ring-orac-focus-ring/30"
                />
                Show reorder attention only ({lowStockCount})
              </label>
              <div className="flex flex-wrap items-center gap-3">
                {canManage && (
                  <Button
                    variant="secondary"
                    onClick={() => setShowMovementForm((prev) => !prev)}
                    aria-expanded={showMovementForm}
                  >
                    + Record movement
                  </Button>
                )}
                {canManage && (
                  <Button
                    variant="primary"
                    onClick={() => { setItemModalError(""); setItemModal({ open: true, data: null }); }}
                  >
                    + New stock item
                  </Button>
                )}
              </div>
            </div>

            {/* Record Movement Form */}
            {canManage && (
              <div className={`min-w-0 ${showMovementForm ? "block mb-6" : "hidden"}`}>
                <form onSubmit={handleMovement} className="rounded-xl border border-orac-border-default bg-orac-surface p-6 shadow-xs">
                  <div className="flex items-center justify-between pb-4 mb-4 border-b border-orac-border-default">
                    <SectionTitle>Record movement</SectionTitle>
                    <Button variant="ghost" size="sm" onClick={() => setShowMovementForm(false)}>
                      Close
                    </Button>
                  </div>
                  <div className="space-y-4">
                    {movementError && (
                      <div ref={movementErrorRef} tabIndex={-1} role="alert" aria-labelledby="inv-movement-error-title" data-evidence="inventory-movement-error" className="rounded-lg border-2 border-orac-danger-text p-3">
                        <h3 id="inv-movement-error-title" className="text-ux-label font-semibold text-orac-danger-text">The movement was not saved</h3>
                        <p className="mt-1 text-ux-body text-orac-text-primary">{movementError}</p>
                      </div>
                    )}
                    <div>
                      <label htmlFor="inv-item" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Item</label>
                      <select id="inv-item"
                        value={form.stock_item_id}
                        onChange={(e) => {
                          const chosen = items.find((i) => i.id === e.target.value);
                          setForm({ ...form, stock_item_id: e.target.value, supplier_id: chosen?.supplier_id || "" });
                        }}
                        className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30"
                        required
                      >
                        <option value="">Select item...</option>
                        {items.map((i) => (
                          <option key={i.id} value={i.id}>{i.item_code} — {i.item_name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="inv-type" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Type</label>
                        <select id="inv-type"
                          value={form.movement_type}
                          onChange={(e) => setForm({ ...form, movement_type: e.target.value, category: "" })}
                          className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30"
                        >
                          <option value="in">Receipt (increases stock)</option>
                          <option value="out">Issue / use (decreases stock)</option>
                          <option value="adjustment">Correction (adjustment)</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor="inv-quantity" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Quantity</label>
                        <input id="inv-quantity"
                          type="number"
                          value={form.quantity}
                          onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                          className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30"
                          required
                          min={form.movement_type === "adjustment" ? undefined : "1"}
                        />
                        {form.movement_type === "adjustment" && (
                          <p className="mt-1 text-ux-caption text-orac-text-muted">Use a signed quantity to correct stock, for example -2 to reduce stock.</p>
                        )}
                      </div>
                    </div>
                    <div>
                      <label htmlFor="inv-reason" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Reason</label>
                      <input id="inv-reason"
                        type="text"
                        value={form.reason}
                        onChange={(e) => setForm({ ...form, reason: e.target.value })}
                        placeholder="e.g. Received from supplier"
                        className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30"
                        required
                      />
                    </div>
                    {isSupplierReceipt(form) && (
                      <div data-evidence="inventory-receipt-source" className="space-y-3 rounded-lg border border-orac-border-default bg-orac-surface-muted p-4">
                        <div>
                          <label htmlFor="inv-received-from-supplier" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Received from (supplier)</label>
                          <select id="inv-received-from-supplier" data-evidence="inventory-receipt-supplier" value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" required>
                            <option value="">Select supplier...</option>
                            {suppliers.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="inv-delivery-note-supplier-i" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Delivery note / supplier invoice no.</label>
                          <input id="inv-delivery-note-supplier-i" data-evidence="inventory-receipt-document" type="text" value={form.source_document_ref} onChange={(e) => setForm({ ...form, source_document_ref: e.target.value })} maxLength={120} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" required />
                          <p className="mt-1 text-ux-caption text-orac-text-muted">Proof of delivery. A client purchase order is not supplier evidence.</p>
                        </div>
                      </div>
                    )}
                    {form.movement_type !== "out" && (
                      <div>
                        <label htmlFor="inv-category-optional" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Category (optional)</label>
                        <select id="inv-category-optional" data-evidence="inventory-movement-category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30">
                          {form.movement_type === "in" ? (
                            <>
                              <option value="">Receipt</option>
                              <option value="return">Return to stock</option>
                            </>
                          ) : (
                            <>
                              <option value="">Controlled correction</option>
                              <option value="scrap">Scrap / write-off</option>
                            </>
                          )}
                        </select>
                      </div>
                    )}
                    {(form.movement_type === "out" || form.movement_type === "adjustment") && (
                      <label className="flex items-start gap-2 text-ux-body text-orac-text-secondary">
                        <input
                          type="checkbox"
                          checked={form.override_negative}
                          onChange={(e) => setForm({ ...form, override_negative: e.target.checked })}
                          className="mt-1 h-4 w-4 rounded border-orac-border-strong text-orac-accent focus:ring-orac-focus-ring/30"
                        />
                        <span>
                          Allow this movement to take stock below zero.
                          <span className="block text-ux-caption text-orac-text-muted">Only Admin or Operations accounts can use this; the server will reject it otherwise.</span>
                        </span>
                      </label>
                    )}
                    <Button type="submit" variant="primary" data-evidence="inventory-submit-movement" disabled={submitting} className="w-full mt-2">
                      {submitting ? "Saving..." : "Submit movement"}
                    </Button>
                  </div>
                </form>
              </div>
            )}

            {/* Stock List */}
            <div className="min-w-0">
              {loading ? (
                <div data-evidence="inventory-stock-loading"><PageLoadingSkeleton label="Loading inventory" /></div>
              ) : lowStockOnly && visibleItems.length === 0 ? (
                <div data-evidence="inventory-stock-filter-empty" className="rounded-xl border border-orac-border-default bg-orac-surface p-8 text-center text-ux-body text-orac-text-muted shadow-xs">
                  No items currently need reorder attention.
                </div>
              ) : (
                <>
                <DownloadListButton name="stock" rows={visibleItems} columns={STOCK_COLUMNS} />
                <DataTable
                  title="Current stock levels"
                  columns={["Item", "On hand", "Reorder level", "Status", ...(seesLedger ? ["Actions"] : [])]}
                  rows={visibleItems}
                  emptyText="No inventory items found."
                  renderRow={(i) => {
                    const needsReorder = i.quantity_on_hand <= i.reorder_level;
                    return (
                      <tr key={i.id} className={`transition-colors hover:bg-orac-row-hover group ${needsReorder ? "!bg-orac-danger-bg shadow-[inset_3px_0_0_var(--orac-danger-border)]" : ""}`}>
                        <td className="px-6 py-4">
                          {seesLedger ? (
                          <a
                            onClick={() => openHistory(i)}
                            className="cursor-pointer text-ux-body font-semibold text-orac-text-primary hover:underline hover:text-orac-accent block"
                          >
                            {i.item_code}
                          </a>
                          ) : <span className="block text-ux-body font-semibold text-orac-text-primary">{i.item_code}</span>}
                          <span className="text-ux-body text-orac-text-secondary block">
                            {i.item_name}
                          </span>
                        </td>
                        <td className="px-6 py-4 tabular-nums">
                          <span className={`font-bold ${needsReorder ? "text-orac-danger-text" : "text-orac-text-primary"}`}>
                            {i.quantity_on_hand} {i.unit_of_measure}
                          </span>
                        </td>
                        <td className="px-6 py-4 tabular-nums text-right text-orac-text-secondary">
                          {i.reorder_level}
                        </td>
                        <td className="px-6 py-4">
                          {needsReorder ? (
                            <span data-evidence="inventory-reorder-badge" className="inline-block">
                              <Badge tone="danger">Reorder now</Badge>
                            </span>
                          ) : (
                            <Badge tone="neutral"><span>OK</span></Badge>
                          )}
                          {/* Explains reorder status using only what the server actually knows
                              (on-hand, reorder level, and supplier lead time when one is
                              recorded) — never an invented lead time or reference. */}
                          {i.reorder_explanation && (
                            <p
                              data-evidence="inventory-reorder-explanation"
                              className={`mt-1 max-w-[280px] text-ux-caption text-orac-text-muted ${needsReorder ? "block" : "sr-only"}`}
                            >
                              {i.reorder_explanation}
                            </p>
                          )}
                        </td>
                        {seesLedger && <td className="px-6 py-4 text-right whitespace-nowrap space-x-2">
                          <Button
                            variant="link"
                            onClick={() => openHistory(i)}
                            className="font-bold text-orac-accent"
                          >
                            History
                          </Button>
                          {canManage && (
                            <Button
                              variant="link"
                              onClick={() => { setItemModalError(""); setItemModal({ open: true, data: i }); }}
                              className="font-bold text-orac-accent"
                            >
                              Edit
                            </Button>
                          )}
                        </td>}
                      </tr>
                    );
                  }}
                />
                </>
              )}
            </div>
          </div>
        )}

        {/* RECONCILIATION TAB - read-only: stored balance vs what the ledger adds up to */}
        {activeTab === "reconciliation" && canManage && (
          <div data-evidence="inventory-reconciliation" className="space-y-4">
            <p className="text-ux-body text-orac-text-secondary">
              Compares each item's balance with its movement history. This view only reports; it never changes stock.
              Quantities are compared within one unit of measure.
            </p>
            {recon.loading ? (
              <div className="py-8 text-center text-ux-body text-orac-text-muted">Checking the ledger...</div>
            ) : recon.error ? (
              <ErrorBanner message={recon.error} />
            ) : recon.data ? (
              <>
                <p data-evidence="inventory-reconciliation-summary" className="text-ux-body font-semibold text-orac-text-primary">
                  {recon.data.totals.reconciled} of {recon.data.totals.items} items reconcile
                  {recon.data.totals.with_exceptions ? ` - ${recon.data.totals.with_exceptions} need attention` : ""}
                  {recon.data.totals.system_exceptions ? ` - ${recon.data.totals.system_exceptions} worksheet usage record(s) never reached the ledger` : ""}
                </p>
                <div className="space-y-3">
                  {recon.data.items.map((r) => (
                    <div key={r.stock_item_id} data-evidence="inventory-reconciliation-row" className="rounded-xl border border-orac-border-default bg-orac-surface p-4 text-ux-body shadow-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-orac-text-primary">{r.item_code} - {r.item_name}</span>
                        <span className={r.status === "reconciled" ? "font-semibold text-orac-success-text" : "font-semibold text-orac-danger-text"}>{r.status === "reconciled" ? "Reconciled" : "Needs attention"}</span>
                      </div>
                      <p className="mt-1 text-ux-caption text-orac-text-muted">
                        On hand {r.quantity_on_hand} {r.unit_of_measure} · ledger balance {r.ledger_balance ?? "none"} · {r.movement_count} movement(s)
                      </p>
                      {r.exceptions.length > 0 && (
                        <ul className="mt-2 list-disc space-y-1 pl-5 text-ux-caption text-orac-danger-text">
                          {r.exceptions.map((x, idx) => (<li key={`${x.code}-${x.movement_id || idx}`}>{reconciliationText(x.code)}: {x.message}</li>))}
                        </ul>
                      )}
                    </div>
                  ))}
                  {recon.data.system_exceptions.map((x) => (
                    <div key={x.material_usage_id} data-evidence="inventory-reconciliation-system" className="rounded-xl border border-orac-danger-border bg-orac-danger-bg p-4 text-ux-caption text-orac-danger-text">{reconciliationText(x.code)}: {x.message}</div>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        )}

        {/* SUPPLIERS TAB */}
        {activeTab === "suppliers" && (
          <div className="space-y-4">
            <div className="flex justify-end">
              {canManage && (
                <Button variant="primary" onClick={() => { setSupplierModalError(""); setSupplierModal({ open: true, data: null }); }}>
                  + Add supplier
                </Button>
              )}
            </div>
            {!loading && <DownloadListButton name="suppliers" rows={suppliers} columns={SUPPLIER_COLUMNS} />}
            {loading ? (
              <div className="py-12 text-center text-ux-body text-orac-text-muted">Loading suppliers...</div>
            ) : (
              <DataTable
                title="Suppliers"
                columns={["Supplier name", "Contact", "Email", "Lead time", "Actions"]}
                rows={suppliers}
                emptyText="No suppliers found."
                renderRow={(s) => (
                  <tr key={s.id} className="transition-colors hover:bg-orac-row-hover group">
                    <td className="px-6 py-4 text-ux-body font-medium text-orac-text-primary">{s.name}</td>
                    <td className="px-6 py-4 text-ux-body text-orac-text-secondary">{s.contact_person || "—"}</td>
                    <td className="px-6 py-4 text-ux-body text-orac-text-muted">{s.email || "—"}</td>
                    <td className="px-6 py-4 text-ux-body text-orac-text-muted">{s.lead_time_days ? `${s.lead_time_days} days` : "—"}</td>
                    <td className="px-6 py-4 text-right">
                      {canManage && (
                        <Button variant="link" onClick={() => { setSupplierModalError(""); setSupplierModal({ open: true, data: s }); }} className="font-bold text-orac-accent">
                          Edit
                        </Button>
                      )}
                    </td>
                  </tr>
                )}
              />
            )}
          </div>
        )}
      </div>

      {/* Item Modal */}
      <Modal title={itemModal.data ? "Edit stock item" : "Create stock item"} isOpen={itemModal.open} onClose={() => { setItemModal({ open: false, data: null }); setItemModalError(""); }} size="lg">
        <form onSubmit={handleItemSave} className="space-y-4">
          {itemModalError && <ErrorBanner message={itemModalError} />}
          <div><label htmlFor="inv-item-code" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Item Code</label><input id="inv-item-code" name="item_code" defaultValue={itemModal.data?.item_code || ""} required className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          <div><label htmlFor="inv-item-name" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Item Name</label><input id="inv-item-name" name="item_name" defaultValue={itemModal.data?.item_name || ""} required className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="inv-unit-of-measure" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Unit of measure</label><input id="inv-unit-of-measure" name="unit_of_measure" defaultValue={itemModal.data?.unit_of_measure || ""} required className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" placeholder="e.g. m2, each, set" /></div>
            <div><label htmlFor="inv-unit-cost" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Unit cost</label><input id="inv-unit-cost" name="unit_cost" type="number" step="0.01" defaultValue={itemModal.data?.unit_cost || "0"} required className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="inv-starting-quantity-on-han" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Starting quantity on hand</label><input id="inv-starting-quantity-on-han" name="quantity_on_hand" type="number" defaultValue={itemModal.data?.quantity_on_hand || "0"} disabled={!!itemModal.data} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-surface-muted focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30 disabled:text-orac-text-muted" /></div>
            <div><label htmlFor="inv-reorder-level" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Reorder level</label><input id="inv-reorder-level" name="reorder_level" type="number" defaultValue={itemModal.data?.reorder_level || "0"} required className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          </div>
          <div>
            <label htmlFor="inv-primary-supplier" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Primary supplier</label>
            <select id="inv-primary-supplier" name="supplier_id" defaultValue={itemModal.data?.supplier_id || ""} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30">
              <option value="">None / Unknown</option>
              {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="pt-4 flex justify-end gap-3">
            <Button variant="secondary" onClick={() => { setItemModal({ open: false, data: null }); setItemModalError(""); }}>Cancel</Button>
            <Button type="submit" variant="primary">Save Item</Button>
          </div>
        </form>
      </Modal>

      {/* Supplier Modal */}
      <Modal title={supplierModal.data ? "Edit supplier" : "Add supplier"} isOpen={supplierModal.open} onClose={() => { setSupplierModal({ open: false, data: null }); setSupplierModalError(""); }} size="lg">
        <form onSubmit={handleSupplierSave} className="space-y-4">
          {supplierModalError && <ErrorBanner message={supplierModalError} />}
          <div><label htmlFor="inv-supplier-name" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Supplier name</label><input id="inv-supplier-name" name="name" defaultValue={supplierModal.data?.name || ""} required className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          <div><label htmlFor="inv-contact-person" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Contact person</label><input id="inv-contact-person" name="contact_person" defaultValue={supplierModal.data?.contact_person || ""} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="inv-email" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Email</label><input id="inv-email" name="email" type="email" defaultValue={supplierModal.data?.email || ""} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
            <div><label htmlFor="inv-phone" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Phone</label><input id="inv-phone" name="phone" defaultValue={supplierModal.data?.phone || ""} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          </div>
          <div><label htmlFor="inv-lead-time-days" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Lead time (days)</label><input id="inv-lead-time-days" name="lead_time_days" type="number" defaultValue={supplierModal.data?.lead_time_days || "0"} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong px-3.5 py-2 text-ux-body text-orac-text-primary bg-orac-canvas focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30" /></div>
          <div className="pt-4 flex justify-end gap-3">
            <Button variant="secondary" onClick={() => { setSupplierModal({ open: false, data: null }); setSupplierModalError(""); }}>Cancel</Button>
            <Button type="submit" variant="primary">Save Supplier</Button>
          </div>
        </form>
      </Modal>

      {/* Movement History Modal */}
      <Modal title={historyModal.item ? `Movement History — ${historyModal.item.item_code}` : "Movement History"} isOpen={historyModal.open} onClose={() => setHistoryModal({ open: false, item: null, movements: [], loading: false, error: "" })}>
        {historyModal.loading ? (
          <div data-evidence="inventory-history-loading" className="py-8 text-center text-ux-body text-orac-text-muted">Loading movement history...</div>
        ) : historyModal.error ? (
          <ErrorBanner message={historyModal.error} />
        ) : historyModal.movements.length === 0 ? (
          <div data-evidence="inventory-history-empty" className="py-8 text-center text-ux-body text-orac-text-muted">No movements recorded for this item yet.</div>
        ) : (
          <div className="max-h-[60vh] space-y-3 overflow-y-auto">
            {historyModal.movements.map((m) => (
              <div key={m.id} data-evidence="inventory-history-row" className="rounded-xl border border-orac-border-default bg-orac-surface p-4 text-ux-body shadow-xs">
                <div className="flex items-center justify-between">
                  <span className={`font-semibold ${m.direction === "increase" ? "text-orac-success-text" : "text-orac-danger-text"}`}>
                    {m.direction === "increase" ? "+" : "-"}{Math.abs(m.quantity)} {m.unit_of_measure || m.item_unit_of_measure}
                  </span>
                  <span className="text-ux-caption text-orac-text-muted">{new Date(m.created_at).toLocaleString()}</span>
                </div>
                <p className="mt-1 text-ux-caption text-orac-text-muted">
                  {m.quantity_before} → {m.quantity_after} {m.unit_of_measure || m.item_unit_of_measure} · {movementLabel(m)}
                </p>
                <p className="mt-1 text-orac-text-primary">{m.reason}</p>
                <p className="mt-1 text-ux-caption text-orac-text-muted">
                  By {m.actor_name || "Unknown user"}
                  {m.reference_label ? <> · {m.reference_label}</> : null}
                  {m.source_document_ref ? <> · Source document {m.source_document_ref}</> : null}
                  {m.override_negative ? <> · Negative-stock override</> : null}
                  {referenceLinkTarget(m, canAccessRoute(user.role, "/worksheets")) ? <> · <Link data-evidence="inventory-history-link" className="text-orac-accent underline" to={referenceLinkTarget(m, true)}>Open Timesheets</Link></> : null}
                </p>
              </div>
            ))}
          </div>
        )}
      </Modal>

    </div>
  );
}
