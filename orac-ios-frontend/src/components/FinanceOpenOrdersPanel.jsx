import React, { useCallback, useEffect, useState } from "react";
import { documents, financeOpenOrders, operationalData } from "../api/client.js";
import DataTable from "./DataTable.jsx";
import StatusBadge from "./StatusBadge.jsx";
import Button from "./ui/Button.jsx";
import CustomerDeliveryPanel from "./CustomerDeliveryPanel.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "./PageStates.jsx";

function money(amount, currency = "USD") {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return "Unknown (reconcile)";
  }
  return `${currency} ${Number(amount).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

export default function FinanceOpenOrdersPanel({ user, refreshKey = 0 }) {
  const [filters, setFilters] = useState({
    department: "all",
    billing_status: "all",
    evidence_status: "all",
    reconciliation_only: false,
    q: ""
  });
  const [schedule, setSchedule] = useState(null);
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [downloadingDoc, setDownloadingDoc] = useState("");
  const [error, setError] = useState("");
  const [exportNotice, setExportNotice] = useState("");

  const canExport = ["Admin", "Finance"].includes(user?.role);

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await financeOpenOrders.list(filters);
      setSchedule(data);
      const orders = data?.orders || [];
      setSelectedOrderId((prev) => {
        if (prev && orders.some((o) => o.order_id === prev)) return prev;
        return orders[0]?.order_id || "";
      });
    } catch (err) {
      setError(err.message || "Unable to load Finance open orders schedule.");
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule, refreshKey]);

  async function handleExportCsv() {
    if (!canExport || exporting) return;
    setExporting(true);
    setError("");
    setExportNotice("");
    try {
      await operationalData.exportPastelReviewOpenOrders(filters);
      setExportNotice("Open Orders review CSV exported. Review-only file; not posted to Pastel.");
    } catch (err) {
      setError(err.message || "Failed to export Open Orders CSV.");
    } finally {
      setExporting(false);
    }
  }

  async function handleDownloadDoc(docKey, actionFn, successLabel) {
    if (downloadingDoc) return;
    setDownloadingDoc(docKey);
    setError("");
    setExportNotice("");
    try {
      await actionFn();
      setExportNotice(`${successLabel} downloaded.`);
    } catch (err) {
      setError(err.message || `Failed to download ${successLabel}.`);
    } finally {
      setDownloadingDoc("");
    }
  }

  const orders = schedule?.orders || [];
  const summary = schedule?.summary || {};
  const wave2WorkflowGaps = schedule?.wave2_workflow_gaps || [];
  const totalsByCurrency = Object.values(schedule?.totals_by_currency || {});
  const filterOptions = schedule?.filter_options || { departments: [], billing_statuses: [], evidence_statuses: [] };
  const unattributed = schedule?.legacy_unattributed_invoices || [];
  const selectedOrder = orders.find((o) => o.order_id === selectedOrderId) || null;

  return (
    <section
      aria-labelledby="finance-open-orders-heading"
      data-evidence="finance-open-orders"
      className="space-y-4 rounded-xl border border-orac-border-default bg-orac-surface p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-orac-border-default pb-4">
        <div>
          <h2 id="finance-open-orders-heading" className="text-ux-section text-orac-text-primary">
            Open Orders &amp; Billing Schedule
          </h2>
          <p className="mt-1 text-ux-secondary text-orac-text-secondary">
            Approved orders, issued vs remaining balances, supporting delivery or work evidence, and historical invoice reconciliation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={loadSchedule} loading={loading}>
            Refresh schedule
          </Button>
          {canExport && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => handleDownloadDoc("schedule-pdf", () => documents.financeSchedulePdf(filters), "Open Orders Schedule PDF")}
                loading={downloadingDoc === "schedule-pdf"}
              >
                Print Schedule PDF
              </Button>
              <Button variant="primary" size="sm" onClick={handleExportCsv} loading={exporting}>
                Export Open Orders CSV
              </Button>
            </>
          )}
        </div>
      </div>

      {error && <ErrorBanner message={error} />}
      {exportNotice && (
        <p role="status" className="rounded-lg border border-orac-success-border bg-orac-success-bg px-4 py-3 text-ux-secondary font-semibold text-orac-success-text">
          {exportNotice}
        </p>
      )}

      {(summary.reconciliation_required_orders > 0 || unattributed.length > 0) && (
        <div
          role="alert"
          data-evidence="open-orders-reconciliation-alert"
          className="rounded-lg border border-orac-danger-border bg-orac-danger-bg px-4 py-3 text-ux-secondary text-orac-danger-text"
        >
          <p className="font-semibold">
            Reconciliation required: {summary.reconciliation_required_orders || 0} order(s) and {unattributed.length} orphaned invoice(s) have missing line links or unattributed totals.
          </p>
          {unattributed.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {unattributed.map((inv) => (
                <li key={`${inv.path}-${inv.id}`}>
                  {inv.invoice_number} ({money(inv.net_amount, inv.currency)}): {inv.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {wave2WorkflowGaps.length > 0 && (
        <div
          role="status"
          data-evidence="open-orders-wave2-gaps"
          className="rounded-lg border border-orac-warning-border bg-orac-warning-bg px-4 py-3 text-ux-secondary text-orac-warning-text"
        >
          <p className="font-semibold">
            Missing workflow recorded for Wave 2: Verified customer Delivery Note / POD &amp; line-linked acceptance
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-ux-caption">
            {wave2WorkflowGaps.map((gap) => (
              <li key={gap.code}>
                [{gap.target_wave}] {gap.message} Affected orders ({gap.affected_order_count}): {gap.affected_quote_numbers.join(", ")}.
              </li>
            ))}
          </ul>
        </div>
      )}

      {totalsByCurrency.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-evidence="open-orders-currency-totals">
          {totalsByCurrency.map((bucket) => (
            <div key={bucket.currency} className="rounded-lg border border-orac-border-default bg-orac-surface-subtle p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ux-sub text-orac-text-primary">{bucket.currency} Schedule Totals</span>
                <span className="text-ux-caption text-orac-text-muted">{bucket.order_count} orders ({bucket.open_count} open)</span>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-ux-secondary">
                <div>
                  <dt className="text-ux-caption text-orac-text-muted">Approved net</dt>
                  <dd className="font-semibold tabular-nums text-orac-text-primary">{money(bucket.approved_net_amount, bucket.currency)}</dd>
                </div>
                <div>
                  <dt className="text-ux-caption text-orac-text-muted">Issued net</dt>
                  <dd className="font-semibold tabular-nums text-orac-text-primary">{money(bucket.issued_net_amount, bucket.currency)}</dd>
                </div>
                <div>
                  <dt className="text-ux-caption text-orac-text-muted">Remaining net</dt>
                  <dd className="font-semibold tabular-nums text-orac-accent">{money(bucket.remaining_net_amount, bucket.currency)}</dd>
                </div>
                <div>
                  <dt className="text-ux-caption text-orac-text-muted">Paid / Credited</dt>
                  <dd className="font-semibold tabular-nums text-orac-text-primary">
                    {money(bucket.paid_amount, bucket.currency)} / {money(bucket.credited_amount, bucket.currency)}
                  </dd>
                </div>
              </dl>
              {bucket.has_unknown_amounts && (
                <p className="mt-2 text-ux-caption text-orac-warning-text">
                  Some orders carry unknown or unallocated amounts; totals exclude unquantified lines until reconciled.
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {loading && !schedule ? (
        <PageLoadingSkeleton label="Loading open orders schedule" />
      ) : (
        <>
          <DataTable
            title="Finance Open Orders"
            count={orders.length}
            compact
            toolbar={
              <div className="grid w-full gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <Field id="oo-search" label="Search quote, PO, customer, invoice">
                  <Input
                    id="oo-search"
                    value={filters.q}
                    onChange={(e) => setFilters((prev) => ({ ...prev, q: e.target.value }))}
                    placeholder="e.g. Q-0001, PO-204, INV-001"
                  />
                </Field>
                <Field id="oo-dept" label="Department">
                  <Select
                    id="oo-dept"
                    value={filters.department}
                    onChange={(e) => setFilters((prev) => ({ ...prev, department: e.target.value }))}
                  >
                    <option value="all">All departments</option>
                    {filterOptions.departments.map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </Select>
                </Field>
                <Field id="oo-billing" label="Billing state">
                  <Select
                    id="oo-billing"
                    value={filters.billing_status}
                    onChange={(e) => setFilters((prev) => ({ ...prev, billing_status: e.target.value }))}
                  >
                    <option value="all">All billing states</option>
                    {filterOptions.billing_statuses.map((s) => (
                      <option key={s} value={s}>{s.replace(/_/g, " ")}</option>
                    ))}
                  </Select>
                </Field>
                <Field id="oo-evidence" label="Evidence state">
                  <Select
                    id="oo-evidence"
                    value={filters.evidence_status}
                    onChange={(e) => setFilters((prev) => ({ ...prev, evidence_status: e.target.value }))}
                  >
                    <option value="all">All evidence states</option>
                    {filterOptions.evidence_statuses.map((s) => (
                      <option key={s} value={s}>{s.replace(/_/g, " ")}</option>
                    ))}
                  </Select>
                </Field>
                <div className="flex items-end">
                  <Button
                    variant={filters.reconciliation_only ? "primary" : "secondary"}
                    size="sm"
                    aria-pressed={filters.reconciliation_only}
                    onClick={() => setFilters((prev) => ({ ...prev, reconciliation_only: !prev.reconciliation_only }))}
                  >
                    {filters.reconciliation_only ? "Showing reconciliation only" : "Filter: Reconciliation"}
                  </Button>
                </div>
              </div>
            }
            columns={[
              "Order / PO",
              "Customer",
              "Department",
              "Evidence",
              "Billing",
              "Settlement",
              "Approved amount",
              "Issued amount",
              "Remaining balance",
              "Invoices"
            ]}
            rows={orders}
            emptyText="No commercial orders match the current filters."
            renderActions={(order) => (
              <Button
                variant="link"
                size="sm"
                aria-expanded={selectedOrderId === order.order_id}
                aria-controls="open-order-detail-panel"
                onClick={() => setSelectedOrderId((prev) => (prev === order.order_id ? "" : order.order_id))}
              >
                {selectedOrderId === order.order_id ? "Hide detail" : "Inspect"}
              </Button>
            )}
            actionLabel="Details"
            renderRow={(order) => (
              <tr
                key={order.order_id}
                className={order.reconciliation_required ? "danger" : undefined}
              >
                <td className="px-6 py-3 font-medium text-orac-text-primary">
                  <div>{order.quote_number}{order.quote_revision ? ` (rev ${order.quote_revision})` : ""}</div>
                  <div className="text-ux-caption text-orac-text-muted">
                    {order.po_reference || "No PO"} {order.received_date ? `· ${order.received_date}` : ""}
                  </div>
                </td>
                <td className="px-6 py-3 text-orac-text-primary">
                  <div>{order.client_name}</div>
                  {order.account_code && <div className="text-ux-caption text-orac-text-muted">{order.account_code}</div>}
                </td>
                <td className="px-6 py-3 text-orac-text-secondary">
                  <div>{order.department}</div>
                  <div className="text-ux-caption text-orac-text-muted">{order.order_type}</div>
                </td>
                <td className="px-6 py-3">
                  <StatusBadge status={order.evidence_status} />
                </td>
                <td className="px-6 py-3">
                  <StatusBadge status={order.billing_status} />
                </td>
                <td className="px-6 py-3">
                  <StatusBadge status={order.settlement_status} />
                </td>
                <td className="px-6 py-3 font-medium text-orac-text-primary">
                  {money(order.approved_net_amount, order.currency)}
                </td>
                <td className="px-6 py-3 font-medium text-orac-text-primary">
                  {money(order.issued_net_amount, order.currency)}
                </td>
                <td className="px-6 py-3 font-semibold text-orac-accent">
                  {money(order.remaining_net_amount, order.currency)}
                </td>
                <td className="px-6 py-3 text-ux-secondary text-orac-text-secondary">
                  <div>{order.invoice_numbers.length ? order.invoice_numbers.join(", ") : "None issued"}</div>
                  {order.reconciliation_required && (
                    <div className="text-ux-caption font-semibold text-orac-danger-text">Reconciliation required</div>
                  )}
                  {order.open_drafts.length > 0 && (
                    <div className="text-ux-caption text-orac-text-muted">
                      {order.open_drafts.length} draft(s) excluded
                    </div>
                  )}
                </td>
              </tr>
            )}
          />

          {selectedOrder && (
            <section
              id="open-order-detail-panel"
              aria-label={`Order trace for ${selectedOrder.quote_number}`}
              data-evidence="open-order-detail"
              className="space-y-4 rounded-lg border border-orac-border-strong bg-orac-surface-subtle p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-orac-border-default pb-3">
                <div>
                  <h3 className="text-ux-sub text-orac-text-primary">
                    Order Trace: {selectedOrder.quote_number} · {selectedOrder.client_name}
                  </h3>
                  <p className="text-ux-caption text-orac-text-secondary">
                    PO: {selectedOrder.po_reference || "None"} · Dept: {selectedOrder.department} · Next action: {selectedOrder.next_action}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <StatusBadge status={selectedOrder.billing_status} />
                  <StatusBadge status={selectedOrder.settlement_status} />
                  {selectedOrder.reconciliation_required && <StatusBadge status="reconciliation_required" />}
                </div>
              </div>

              <div className="flex flex-wrap gap-2" data-evidence="open-order-document-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={downloadingDoc === `pack:${selectedOrder.order_id}`}
                  onClick={() => handleDownloadDoc(`pack:${selectedOrder.order_id}`, () => documents.download("invoice_readiness_pack", selectedOrder.order_id), `Readiness Pack (${selectedOrder.quote_number})`)}
                >
                  Readiness Pack PDF
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={downloadingDoc === `preview:${selectedOrder.order_id}`}
                  onClick={() => handleDownloadDoc(`preview:${selectedOrder.order_id}`, () => documents.download("invoice_previews", selectedOrder.order_id), `Invoice Preview (${selectedOrder.quote_number})`)}
                >
                  Invoice Preview PDF
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={downloadingDoc === `ack:${selectedOrder.order_id}`}
                  onClick={() => handleDownloadDoc(`ack:${selectedOrder.order_id}`, () => documents.download("order_acknowledgments", selectedOrder.order_id), `Order Acknowledgment (${selectedOrder.quote_number})`)}
                >
                  Order Acknowledgment PDF
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={downloadingDoc === `dn:${selectedOrder.order_id}`}
                  onClick={() => handleDownloadDoc(`dn:${selectedOrder.order_id}`, () => documents.download("delivery_notes", selectedOrder.order_id), `Delivery Note (${selectedOrder.quote_number})`)}
                >
                  Delivery Note PDF
                </Button>
                {selectedOrder.client_id && (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={downloadingDoc === `stmt:${selectedOrder.client_id}`}
                    onClick={() => handleDownloadDoc(`stmt:${selectedOrder.client_id}`, () => documents.download("client_statements", selectedOrder.client_id), `Client Statement (${selectedOrder.client_name})`)}
                  >
                    Client Statement PDF
                  </Button>
                )}
              </div>

              <CustomerDeliveryPanel order={selectedOrder} user={user} onChanged={loadSchedule} />

              {selectedOrder.exceptions.length > 0 && (
                <div className="space-y-2" data-evidence="open-order-exceptions">
                  <h4 className="text-ux-label text-orac-text-primary">Blockers &amp; Reconciliation Exceptions</h4>
                  <ul className="space-y-1.5">
                    {selectedOrder.exceptions.map((ex, i) => (
                      <li
                        key={`${ex.code}-${i}`}
                        className={`rounded-md border px-3 py-2 text-ux-secondary ${
                          ex.blocking
                            ? "border-orac-danger-border bg-orac-danger-bg text-orac-danger-text"
                            : "border-orac-warning-border bg-orac-warning-bg text-orac-warning-text"
                        }`}
                      >
                        <span className="font-semibold">{ex.code}:</span> {ex.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <DataTable
                title="Order Lines & Allocations"
                count={selectedOrder.lines.length}
                compact
                columns={[
                  "Line",
                  "Basis",
                  "Ordered qty",
                  "Evidence summary",
                  "Approved amount",
                  "Issued amount",
                  "Remaining balance",
                  "Allocations / Invoices"
                ]}
                rows={selectedOrder.lines}
                emptyText="No quote lines recorded for this order."
                renderRow={(line) => (
                  <tr key={line.quote_line_id}>
                    <td className="px-6 py-3 font-medium text-orac-text-primary">{line.description}</td>
                    <td className="px-6 py-3 text-orac-text-secondary">{line.pricing_basis} ({line.unit_of_measure})</td>
                    <td className="px-6 py-3">{line.ordered_quantity ?? "-"}</td>
                    <td className="px-6 py-3 text-ux-secondary text-orac-text-secondary">
                      {line.evidence?.delivery_status ? (
                        <div className="space-y-0.5">
                          <div>
                            Customer delivery: {line.evidence.delivered_quantity ?? 0} of {line.evidence.ordered_quantity ?? 0} verified ({line.evidence.delivery_status.replace(/_/g, " ")})
                          </div>
                          <div className="text-ux-caption text-orac-text-muted">
                            Internal fulfillment (SIV / usage): {line.evidence.internal_fulfilled_quantity ?? 0} of {line.evidence.ordered_quantity ?? 0}
                          </div>
                        </div>
                      ) : (
                        `${line.evidence?.approved_worksheet_count || 0} Timesheet(s), ${line.evidence?.approved_hours || 0}h${
                          line.evidence?.uncovered_worksheet_count > 0 ? `, ${line.evidence.uncovered_worksheet_count} uncovered` : ""
                        }`
                      )}
                    </td>
                    <td className="px-6 py-3">{money(line.approved_net_amount, selectedOrder.currency)}</td>
                    <td className="px-6 py-3">{money(line.issued_net_amount, selectedOrder.currency)}</td>
                    <td className="px-6 py-3 font-semibold text-orac-accent">{money(line.remaining_net_amount, selectedOrder.currency)}</td>
                    <td className="px-6 py-3 text-ux-caption text-orac-text-secondary">
                      {line.allocations.length > 0 ? (
                        <ul className="space-y-1">
                          {line.allocations.map((a, idx) => (
                            <li key={`${a.invoice_id}-${idx}`}>
                              {a.invoice_number}: {a.quantity !== null ? `${a.quantity} units · ` : ""}{money(a.net_amount, selectedOrder.currency)}
                              {a.attribution_status === "unallocated" ? " [Unallocated — reconcile]" : ""}
                              {a.sources?.length > 0 ? ` (${a.sources.map((s) => `${s.source_type}:${s.source_id}`).join(", ")})` : ""}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span>{line.line_status === "reconciliation_required" ? "Unallocated (reconciliation required)" : "None yet"}</span>
                      )}
                    </td>
                  </tr>
                )}
              />

              <DataTable
                title="Issued Invoices on Order"
                count={selectedOrder.invoices.length}
                compact
                columns={[
                  "Invoice",
                  "Path",
                  "Issue date",
                  "Approved / Net amount",
                  "Paid amount",
                  "Credited amount",
                  "Line attribution",
                  "Reconciliation"
                ]}
                rows={selectedOrder.invoices}
                emptyText="No active issued invoices for this order."
                renderRow={(inv) => (
                  <tr key={`${inv.path}-${inv.id}`} className={inv.reconciliation_required ? "danger" : undefined}>
                    <td className="px-6 py-3 font-medium text-orac-text-primary">{inv.invoice_number}</td>
                    <td className="px-6 py-3 text-orac-text-secondary">{inv.path}</td>
                    <td className="px-6 py-3 text-orac-text-secondary">{inv.issue_date || "Unrecorded"}</td>
                    <td className="px-6 py-3">{money(inv.net_amount, inv.currency)}</td>
                    <td className="px-6 py-3">{money(inv.paid_amount, inv.currency)}</td>
                    <td className="px-6 py-3">{money(inv.credited_amount, inv.currency)}</td>
                    <td className="px-6 py-3">
                      <StatusBadge status={inv.line_attribution_status} />
                    </td>
                    <td className="px-6 py-3 text-ux-caption text-orac-text-secondary">
                      {inv.reconciliation_required ? inv.attribution_note || "Reconciliation required" : inv.accounting_status}
                    </td>
                  </tr>
                )}
              />

              {((selectedOrder.missing_workflows || []).length > 0 || (selectedOrder.unmatched_internal_items || []).length > 0 || (selectedOrder.unmatched_delivery_items || []).length > 0) && (
                <div className="grid gap-3 sm:grid-cols-2" data-evidence="open-order-wave2-and-unmatched">
                  {(selectedOrder.missing_workflows || []).length > 0 && (
                    <div className="rounded-lg border border-orac-warning-border bg-orac-warning-bg p-3 text-orac-warning-text">
                      <h4 className="text-ux-label">Missing Workflows Recorded for Wave 2</h4>
                      <ul className="mt-2 space-y-1 text-ux-caption">
                        {selectedOrder.missing_workflows.map((mw) => (
                          <li key={mw.code}>[{mw.target_wave}] {mw.workflow}: {mw.message}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {((selectedOrder.unmatched_internal_items || []).length > 0 || (selectedOrder.unmatched_delivery_items || []).length > 0) && (
                    <div className="rounded-lg border border-orac-border-default bg-orac-surface p-3">
                      <h4 className="text-ux-label text-orac-text-primary">Unmatched Internal Stock / Delivery Records</h4>
                      <ul className="mt-2 space-y-1 text-ux-caption text-orac-text-secondary">
                        {(selectedOrder.unmatched_internal_items || []).map((item, idx) => (
                          <li key={`ui-${item.id}-${idx}`}>{item.reference} ({item.type}, qty {item.quantity}): {item.reason}</li>
                        ))}
                        {(selectedOrder.unmatched_delivery_items || []).map((item, idx) => (
                          <li key={`ud-${item.id}-${idx}`}>{item.reference} (delivery qty {item.quantity}): {item.reason}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {(selectedOrder.open_drafts.length > 0 || selectedOrder.voided_invoices.length > 0) && (
                <div className="grid gap-3 sm:grid-cols-2" data-evidence="open-order-excluded-records">
                  {selectedOrder.open_drafts.length > 0 && (
                    <div className="rounded-lg border border-orac-border-default bg-orac-surface p-3">
                      <h4 className="text-ux-label text-orac-text-primary">Open Drafts (Excluded from Issued Totals)</h4>
                      <ul className="mt-2 space-y-1 text-ux-caption text-orac-text-secondary">
                        {selectedOrder.open_drafts.map((d) => (
                          <li key={d.id}>{d.id} ({d.path}) · {money(d.net_amount, selectedOrder.currency)} · prepared</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {selectedOrder.voided_invoices.length > 0 && (
                    <div className="rounded-lg border border-orac-border-default bg-orac-surface p-3">
                      <h4 className="text-ux-label text-orac-text-primary">Voided Invoices (Excluded from Issued Totals)</h4>
                      <ul className="mt-2 space-y-1 text-ux-caption text-orac-text-secondary">
                        {selectedOrder.voided_invoices.map((v) => (
                          <li key={v.id}>{v.invoice_number} ({v.path}) · {money(v.net_amount, selectedOrder.currency)} · voided</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
