import React, { useCallback, useEffect, useRef, useState } from "react";
import { ImportCheck, ReconciliationReport } from "./PastelReviewReports.jsx";
import Button from "./ui/Button.jsx";
import Badge from "./ui/Badge.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import { operationalData, pastelBatches, reports } from "../api/client.js";
import { formatAmount } from "../quoteModel.js";

const BATCH_STATUS_TONE = {
  exported_awaiting_reconciliation: "warning",
  reconciled: "success",
  failed: "danger"
};

const TOTAL_FIELDS = {
  confirmed_exclusive_total: "Exclusive",
  confirmed_tax_total: "Tax",
  confirmed_inclusive_total: "Inclusive"
};

function readyToReconcile(batch, form) {
  return batch.lines?.length > 0 && batch.lines.every(line => form.documents?.[line.invoice_id]?.trim() &&
      (batch.lines.length === 1 || form.lineTotals?.[line.invoice_id]?.trim())) &&
    Object.keys(TOTAL_FIELDS).every(key => form[key]?.trim()) && form.codes_verified;
}

function amount(value) {
  return value == null ? "—" : formatAmount(value);
}

export default function PastelParallelReviewPanel({ invoices = [], user }) {
  const [downloading, setDownloading] = useState("");
  const [exportNotice, setExportNotice] = useState("");
  const [exportError, setExportError] = useState("");
  const [batchOverview, setBatchOverview] = useState(null);
  const latestOverview = useRef(0);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState([]);
  const [batchMode, setBatchMode] = useState("test_company_rehearsal");
  const [batchPeriod, setBatchPeriod] = useState("");
  const [testCurrency, setTestCurrency] = useState("");
  const [batchBusy, setBatchBusy] = useState("");
  const [mappingClientCode, setMappingClientCode] = useState({ clientId: "", code: "" });
  const [reconcileForms, setReconcileForms] = useState({});

  const [check, setCheck] = useState(null);
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [visibleInvoices, setVisibleInvoices] = useState(8);
  const period = Number(batchPeriod);
  const validBatchPeriod = Number.isInteger(period) && period >= 1 && period <= 13;
  const canExport = ["Admin", "Finance"].includes(user?.role);
  const isCurrentTarget = batchOverview?.mode === batchMode;
  const eligibleInvoices = isCurrentTarget ? batchOverview.eligible_invoices : [];
  const selectedInvoices = eligibleInvoices.filter(inv => selectedInvoiceIds.includes(inv.invoice_id));
  const requiresCurrency = selectedInvoices.some(inv => inv.requires_rehearsal_currency);
  const homeCurrency = batchOverview?.mapping?.home_currency;
  const pending = eligibleInvoices.filter(inv => !inv.already_batched);
  const filtered = eligibleInvoices.filter(inv =>
    [inv.invoice_number, inv.client_name, inv.customer_account_code].some(value =>
      String(value || "").toLowerCase().includes(invoiceSearch.trim().toLowerCase())));
  const checkIds = selectedInvoiceIds.length ? selectedInvoiceIds : pending.map(inv => inv.invoice_id);
  const checkKey = JSON.stringify([batchMode, batchPeriod, testCurrency, checkIds, selectedInvoiceIds.length]);
  const currentCheck = check?.key === checkKey && check?.overview === batchOverview ? check.report : null;
  const readyToCreate = currentCheck?.rejected_count === 0 &&
    currentCheck.valid_count === selectedInvoiceIds.length && isCurrentTarget && validBatchPeriod && !batchBusy &&
    selectedInvoices.length > 0 && selectedInvoices.length === selectedInvoiceIds.length &&
    selectedInvoices.every(inv => inv.eligible_for_batch) &&
    (!requiresCurrency || (homeCurrency && testCurrency === homeCurrency));

  const loadBatches = useCallback(async () => {
    if (!canExport) return;
    setCheck(null);
    const requestNumber = ++latestOverview.current;
    try {
      const res = await pastelBatches.overview(batchMode);
      if (latestOverview.current === requestNumber) {
        setBatchOverview(res);
        setTestCurrency("");
        setSelectedInvoiceIds(ids => ids.filter(id => res.eligible_invoices.some(inv => inv.invoice_id === id && inv.eligible_for_batch)));
      }
    } catch (err) {
      if (latestOverview.current === requestNumber) {
        setBatchOverview(null);
        setSelectedInvoiceIds([]);
        setExportError(err.message || "Unable to load the Pastel batch target.");
      }
    }
  }, [batchMode, canExport]);

  useEffect(() => {
    loadBatches();
  }, [loadBatches, invoices.length]);

  async function handleDownload(type, action) {
    if (!canExport || downloading) return;
    setDownloading(type);
    setExportNotice("");
    setExportError("");
    try {
      await action();
      setExportNotice(`Export generated: ${type}. Remember that this file is strictly for comparison review and must not be posted directly into live accounts.`);
    } catch (err) {
      setExportError(err.message || `Failed to generate ${type} export.`);
    } finally {
      setDownloading("");
    }
  }

  function toggleInvoice(invId) {
    setTestCurrency("");
    setSelectedInvoiceIds((prev) => (prev.includes(invId) ? prev.filter((id) => id !== invId) : [...prev, invId]));
  }

  async function handleSaveCustomerCode(clientId, code) {
    if (!canExport || !isCurrentTarget || !clientId || !code || batchBusy) return;
    setBatchBusy(`map:${clientId}`);
    setExportError("");
    setExportNotice("");
    try {
      await pastelBatches.updateMappings({ mode: batchMode, customer_codes: { [clientId]: code } });
      setMappingClientCode({ clientId: "", code: "" });
      setExportNotice(`Pastel customer code mapping '${code.toUpperCase()}' saved for client ${clientId}. Verify that code exists in the selected Sage company before generating a batch.`);
      await loadBatches();
    } catch (err) {
      setExportError(err.message || "Failed to save Pastel customer code mapping.");
    } finally {
      setBatchBusy("");
    }
  }

  async function handleCheck() {
    if (!canExport || !isCurrentTarget || batchBusy || !checkIds.length) return;
    setBatchBusy("check");
    setCheck(null);
    setExportError("");
    setExportNotice("");
    try {
      const report = await pastelBatches.check({
        mode: batchMode, period: batchPeriod || null, invoice_ids: checkIds,
        ...(testCurrency ? { rehearsal_currency: testCurrency } : {})
      });
      setCheck({ report, key: checkKey, overview: batchOverview });
    } catch (error) {
      setExportError(error.message || "Unable to check these invoices.");
    } finally {
      setBatchBusy("");
    }
  }

  async function handleCreateBatch() {
    if (!canExport || !readyToCreate) return;
    setBatchBusy("create-batch");
    setExportError("");
    setExportNotice("");
    try {
      setCheck(null);
      const res = await pastelBatches.createBatch({
        invoice_ids: selectedInvoiceIds,
        ...(requiresCurrency ? { rehearsal_currency: testCurrency } : {}),
        mode: batchMode,
        period
      });
      const created = res?.data || res;
      setSelectedInvoiceIds([]);
      setExportNotice(
        `Positional batch ${created.orac_reference} exported (${created.status}; posted: ${created.posted ? "Yes" : "No"}). Track the Pastel document number upon import before marking reconciled.`
      );
      await loadBatches();
    } catch (err) {
      setExportError(err.message || "Failed to create Sage Pastel positional batch.");
    } finally {
      setBatchBusy("");
    }
  }

  async function handleReconcile(batch, outcome) {
    if (!canExport || batchBusy) return;
    const form = reconcileForms[batch.id] || {};
    if (outcome === "reconciled" && !readyToReconcile(batch, form)) return;
    setBatchBusy(`rec:${batch.id}`);
    setExportError("");
    setExportNotice("");
    try {
      const payload = outcome === "failed"
        ? { outcome: "failed", failure_reason: form.failure_reason }
        : {
          outcome: "reconciled",
          pastel_document_number: form.documents[batch.lines[0].invoice_id],
          line_document_numbers: form.documents,
          line_inclusive_totals: form.lineTotals,
          confirmed_exclusive_total: form.confirmed_exclusive_total,
          confirmed_tax_total: form.confirmed_tax_total,
          confirmed_inclusive_total: form.confirmed_inclusive_total,
          codes_verified: form.codes_verified
        };
      const res = await pastelBatches.reconcile(batch.id, payload);
      const updated = res?.data || res;
      setExportNotice(
        outcome === "failed"
          ? `Batch ${updated.orac_reference} recorded as failed_unposted (posted remains false).`
          : `Batch ${updated.orac_reference} reconciled. No posting was performed.`
      );
      await loadBatches();
    } catch (err) {
      setExportError(err.message || "Reconciliation failed.");
    } finally {
      setBatchBusy("");
    }
  }

  const unmappedClients = eligibleInvoices.filter(
    (inv) => inv.client_id && inv.blockers?.some((blocker) =>
      ["PASTEL_CUSTOMER_CODE_MISSING", "PASTEL_CUSTOMER_CODE_INVALID"].includes(blocker.code))
  );

  return (
    <section aria-labelledby="pastel-review-title" className="rounded-xl border border-orac-border bg-orac-surface p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-orac-border pb-4">
        <div>
          <h2 id="pastel-review-title" className="text-ux-title font-semibold text-orac-text-primary">
            Sage Pastel Parallel Review & Reconciliation
          </h2>
          <p className="mt-1 text-ux-secondary text-orac-text-secondary">
            Parallel audit comparison ledger. Every CSV export is strictly non-posting pending formal positional batch rehearsal and reconciliation.
          </p>
        </div>
        <div className="rounded-md border border-orac-warning-border bg-orac-warning-bg px-3 py-1.5 text-ux-caption font-semibold text-orac-warning-text">
          [PASTEL PARALLEL MODE — REVIEW ONLY / NOT POSTED]
        </div>
      </div>

      {exportNotice && (
        <div role="status" className="mt-3 rounded-lg border border-orac-border bg-orac-surface-muted px-4 py-3 text-ux-body text-orac-text-primary">
          {exportNotice}
        </div>
      )}

      {exportError && (
        <div role="alert" className="mt-3 rounded-lg border border-orac-danger-border bg-orac-danger-bg px-4 py-3 text-ux-body text-orac-danger-text">
          {exportError}
        </div>
      )}

      <details className="mt-3">
        <summary className="cursor-pointer text-ux-body font-semibold text-orac-text-primary">Review CSV downloads</summary>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-orac-border bg-orac-surface-muted p-4">
          <div className="font-semibold text-ux-body text-orac-text-primary">Invoices Export</div>
          <div className="mt-1 text-ux-caption text-orac-text-muted">
            Billable invoice lines with accounting codes, equipment tags, and amounts in the invoice currency.
          </div>
          <div className="mt-3">
            <Button
              variant="outline"
              size="sm"
              disabled={!canExport || downloading === "invoices"}
              onClick={() => handleDownload("invoices", () => reports.exportPastel())}
            >
              {downloading === "invoices" ? "Preparing..." : "Download Invoices CSV"}
            </Button>
          </div>
        </div>

        <div className="rounded-lg border border-orac-border bg-orac-surface-muted p-4">
          <div className="font-semibold text-ux-body text-orac-text-primary">Quotes Review Export</div>
          <div className="mt-1 text-ux-caption text-orac-text-muted">
            Commercial pipeline quotes comparison data formatted for Sage review.
          </div>
          <div className="mt-3">
            <Button
              variant="outline"
              size="sm"
              disabled={!canExport || downloading === "quotes"}
              onClick={() => handleDownload("quotes", () => reports.exportPastelReviewQuotes())}
            >
              {downloading === "quotes" ? "Preparing..." : "Download Quotes CSV"}
            </Button>
          </div>
        </div>

        <div className="rounded-lg border border-orac-border bg-orac-surface-muted p-4">
          <div className="font-semibold text-ux-body text-orac-text-primary">Invoice-Ready Work</div>
          <div className="mt-1 text-ux-caption text-orac-text-muted">
            Supervisor-approved dispatches with verified purchase orders ready to bill.
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!canExport || downloading === "invoice-ready"}
              onClick={() => handleDownload("invoice-ready", () => reports.exportPastelReviewInvoiceReady())}
            >
              {downloading === "invoice-ready" ? "Preparing..." : "Download Ready CSV"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!canExport || downloading === "open-orders"}
              onClick={() => handleDownload("open-orders", () => operationalData.exportPastelReviewOpenOrders())}
            >
              {downloading === "open-orders" ? "Preparing..." : "Download Open Orders CSV"}
            </Button>
          </div>
        </div>
      </div>

      </details>
      {canExport && <Button size="sm" variant="outline" disabled={Boolean(batchBusy)} onClick={() => {
        setExportError("");
        loadBatches();
      }}>Refresh Pastel mappings and invoices</Button>}
      {canExport && batchOverview && (
        <div data-evidence="pastel-positional-batch-workflow" className="mt-6 border-t border-orac-border pt-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-ux-body font-semibold text-orac-text-primary">
                Sage 50cloud Pastel Partner Positional Batch Export & Reconciliation
              </h3>
              <p className="text-ux-caption text-orac-text-muted">
                Separate from review CSVs. Tracks ORAC batch reference and Pastel document number independently; exporting never marks an invoice posted.
              </p>
            </div>
            <Badge tone={batchOverview.rehearsal_reconciled ? "success" : "warning"}>
              {batchOverview.rehearsal_reconciled
                ? "Test company totals reconciled · No posting"
                : "Test Company Rehearsal Required Before Live"}
            </Badge>
          </div>

          {isCurrentTarget && <ReconciliationReport key={batchMode} report={batchOverview.reconciliation_report} />}
          {isCurrentTarget && <p className="text-ux-body text-orac-text-secondary">
            Target currency {homeCurrency || "missing · ask Admin to enter it in Sage Pastel settings"}.
            General ledger lines export the full amount. Item lines keep the quantity and unit price.
          </p>}
          {unmappedClients.length > 0 && (
            <div className="rounded-lg border border-orac-warning-border bg-orac-warning-bg p-3 space-y-2">
              <div className="text-ux-caption font-semibold text-orac-warning-text">
                Approved Pastel customer code required for {unmappedClients[0].client_name}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Field id="pastel-map-code" label={`Customer Code for ${unmappedClients[0].client_name}`}>
                  <Input
                    id="pastel-map-code"
                    placeholder="e.g. APEX01"
                    maxLength={6}
                    value={mappingClientCode.clientId === unmappedClients[0].client_id ? mappingClientCode.code : ""}
                    onChange={(e) => setMappingClientCode({ clientId: unmappedClients[0].client_id, code: e.target.value })}
                  />
                </Field>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!mappingClientCode.code || mappingClientCode.clientId !== unmappedClients[0].client_id || Boolean(batchBusy)}
                  onClick={() => handleSaveCustomerCode(unmappedClients[0].client_id, mappingClientCode.code)}
                >
                  Save Customer Code
                </Button>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-orac-border bg-orac-surface-muted p-4 space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <Field id="pb-mode" label="Batch Target">
                  <Select id="pb-mode" value={batchMode} disabled={Boolean(batchBusy)} onChange={(e) => {
                    latestOverview.current += 1;
                    setSelectedInvoiceIds([]);
                    setBatchPeriod("");
                    setMappingClientCode({ clientId: "", code: "" });
                    setExportError("");
                    setExportNotice("");
                    setInvoiceSearch("");
                    setVisibleInvoices(8);
                    setTestCurrency("");
                    setCheck(null);
                    setBatchMode(e.target.value);
                  }}>
                    <option value="test_company_rehearsal">Pastel Test Company Rehearsal</option>
                    <option value="production_staged" disabled={!batchOverview.rehearsal_reconciled}>
                      Production Staged (Requires Rehearsal Tie-Out)
                    </option>
                  </Select>
                </Field>
                <Field id="pb-period" label="Sage Period (1-13)">
                  <Input id="pb-period" disabled={Boolean(batchBusy)} type="number" min="1" max="13" value={batchPeriod} onChange={(e) => setBatchPeriod(e.target.value)} className="w-28" />
                </Field>
              </div>
              <Button variant="outline" size="sm" onClick={handleCheck}
                disabled={!isCurrentTarget || !checkIds.length || Boolean(batchBusy)}>
                {batchBusy === "check" ? "Checking…" : selectedInvoiceIds.length ? "Check selected invoices" : "Check all unbatched invoices"}
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={!readyToCreate}
                onClick={handleCreateBatch}
              >
                {batchBusy === "create-batch"
                  ? "Exporting Positional Batch..."
                  : `Generate Positional Batch (${selectedInvoiceIds.length})`}
              </Button>
            </div>

            <p className="text-ux-caption text-orac-text-secondary">
              Choose a period and select invoices. Check the selection before creating a file. With no selection, the check covers all unbatched invoices.
            </p>
            <ImportCheck report={currentCheck} />
            {requiresCurrency && homeCurrency && <label className="flex gap-2 text-ux-body text-orac-text-primary">
              <Input type="checkbox" className="!w-5 !min-h-0 h-5 shrink-0" disabled={Boolean(batchBusy)} checked={testCurrency === homeCurrency}
                onChange={event => setTestCurrency(event.target.checked ? homeCurrency : "")} />
              Use {homeCurrency} for this rehearsal only on invoices with no recorded currency. No conversion will be made.
            </label>}
            {!isCurrentTarget ? (
              <p className="text-ux-caption text-orac-text-muted">{exportError || "Loading invoices for this batch target…"}</p>
            ) : eligibleInvoices.length === 0 ? (
              <p className="text-ux-caption text-orac-text-muted">No active issued invoices found for positional batching.</p>
            ) : (
              <>
              <Input aria-label="Find invoices for Pastel" placeholder="Find invoice, customer or account code"
                value={invoiceSearch} onChange={event => { setInvoiceSearch(event.target.value); setVisibleInvoices(8); }} />
              {!filtered.length && <p>No invoices match this search.</p>}
              <ul className="space-y-2">
                {filtered.slice(0, visibleInvoices).map((inv) => {
                  const selected = selectedInvoiceIds.includes(inv.invoice_id);
                  return (
                    <li key={inv.invoice_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-orac-border bg-orac-surface px-3 py-2">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ux-body text-orac-text-primary">{inv.invoice_number}</span>
                          <Badge tone={inv.invoice_source === "v5" ? "info" : "neutral"}>{inv.invoice_source.toUpperCase()}</Badge>
                          <span className="text-ux-caption text-orac-text-secondary">
                            {inv.client_name} ({inv.customer_account_code || "No Code"})
                          </span>
                        </div>
                        <div className="text-ux-caption text-orac-text-muted">
                          {inv.sage_date || "Invalid date"} · {inv.currency || "Source currency missing"} · Excl {amount(inv.exclusive_amount)} · Tax {amount(inv.tax_amount)} · Incl {amount(inv.inclusive_amount)}
                          {inv.sage_due_date && <span className="block">Payment due {inv.sage_due_date} · {inv.due_date_basis === "recorded" ? "Recorded on invoice" :
                            `${inv.payment_days} days from ${inv.due_date_basis === "month_end" ? "month end" : "invoice date"}`}</span>}
                        </div>
                        {inv.blockers?.length > 0 && (
                          inv.blockers.map(blocker => <div key={blocker.code} className="text-ux-caption text-orac-danger-text">{blocker.message}</div>)
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant={selected ? "primary" : "outline"}
                        disabled={!inv.eligible_for_batch || Boolean(batchBusy)}
                        onClick={() => toggleInvoice(inv.invoice_id)}
                      >
                        {inv.already_batched ? `Batched (${inv.existing_batch_reference})` : selected ? "Selected" : "Select Invoice"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
              {filtered.length > visibleInvoices &&
                <Button size="sm" variant="outline" onClick={() => setVisibleInvoices(visibleInvoices + 8)}>
                  Show more invoices ({filtered.length - visibleInvoices})
                </Button>}
              </>
            )}
          </div>

          {isCurrentTarget && (batchOverview.batches || []).length > 0 && (
            <div className="space-y-2">
              <h4 className="text-ux-body font-semibold text-orac-text-primary">
                Positional Batch Ledger & Reconciliation History
              </h4>
              {batchOverview.batches.map((batch) => {
                const form = reconcileForms[batch.id] || {};
                const updateForm = (patch) =>
                  setReconcileForms((prev) => ({ ...prev, [batch.id]: { ...(prev[batch.id] || {}), ...patch } }));
                return (
                  <div key={batch.id} data-evidence={`pastel-batch-${batch.orac_reference}`} className="rounded-lg border border-orac-border bg-orac-surface-muted p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ux-body text-orac-text-primary">ORAC Ref: {batch.orac_reference}</span>
                          <Badge tone={BATCH_STATUS_TONE[batch.status] || "neutral"}>{batch.status}</Badge>
                          <Badge tone={batch.posted ? "success" : "neutral"}>{batch.posted ? "Posted" : "Not Posted"}</Badge>
                        </div>
                        <div className="text-ux-caption text-orac-text-muted">
                          {batch.currency || "Currency unrecorded"} · Excl {amount(batch.control_totals.exclusive_total)} · Tax {amount(batch.control_totals.tax_total)} · Incl {amount(batch.control_totals.inclusive_total)}
                          {batch.lines.map(line => <div key={line.id}>
                            {line.invoice_number} · {line.customer_account_code} · Period {line.period} · Pastel {line.pastel_document_number || "unassigned"}
                            {line.rehearsal_currency && " · Test currency only"} · {line.sage_due_date ? "Payment due " + line.sage_due_date : "Earlier format. Check the due date in Sage."}
                          </div>)}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleDownload(`batch-${batch.orac_reference}`, () => pastelBatches.downloadExport(batch.id))}
                      >
                        Download Sage CSV
                      </Button>
                    </div>

                    {batch.status === "exported_awaiting_reconciliation" && (
                      <div className="space-y-3 border-t border-orac-border pt-3">
                        <p className="text-ux-caption text-orac-text-muted">Enter the document numbers and totals shown in Pastel. Enter 0 for zero tax.</p>
                        <div className="grid gap-3 sm:grid-cols-3">
                          {batch.lines.map(line => (
                            <Field key={line.invoice_id} id={`rec-doc-${line.id}`} label={`Pastel number for ${line.invoice_number}`} required>
                              <Input id={`rec-doc-${line.id}`} maxLength={8}
                                value={form.documents?.[line.invoice_id] || ""}
                                onChange={event => updateForm({ documents: { ...form.documents, [line.invoice_id]: event.target.value } })} />
                            </Field>
                          ))}
                        </div>
                        <div className="grid gap-3 sm:grid-cols-3">
                          {batch.lines.length > 1 && batch.lines.map(line => (
                            <Field key={line.id} id={`rec-total-${line.id}`} label={`Sage inclusive for ${line.invoice_number}`} required>
                              <Input id={`rec-total-${line.id}`} type="number" min="0" step="0.01"
                                value={form.lineTotals?.[line.invoice_id] ?? ""}
                                onChange={event => updateForm({ lineTotals: { ...form.lineTotals, [line.invoice_id]: event.target.value } })} />
                            </Field>
                          ))}
                          {Object.entries(TOTAL_FIELDS).map(([key, label]) => (
                            <Field key={key} id={`rec-${key}-${batch.id}`} label={`${label} (${batch.currency || "check currency"})`} required>
                              <Input id={`rec-${key}-${batch.id}`} type="number" min="0" step="0.01"
                                value={form[key] ?? ""} onChange={event => updateForm({ [key]: event.target.value })} />
                            </Field>
                          ))}
                        </div>
                        <label className="flex gap-2 text-ux-body text-orac-text-primary">
                          <Input type="checkbox" className="!w-5 !min-h-0 h-5 shrink-0" checked={Boolean(form.codes_verified)}
                            onChange={event => updateForm({ codes_verified: event.target.checked })} />
                          I checked the company, customer, currency basis, period, payment due date, account or item and tax codes in Sage.
                        </label>
                        <Button size="sm" variant="primary" disabled={!readyToReconcile(batch, form) || Boolean(batchBusy)}
                          onClick={() => handleReconcile(batch, "reconciled")}>Confirm Tie-Out</Button>
                        <details>
                          <summary>Record a failed import</summary>
                          <p className="text-ux-caption text-orac-text-muted">Check that none of these invoices was imported before releasing them for export again.</p>
                          <Field id={`rec-fail-${batch.id}`} label="Reason for failure">
                            <Input id={`rec-fail-${batch.id}`} value={form.failure_reason || ""}
                              onChange={event => updateForm({ failure_reason: event.target.value })} />
                          </Field>
                          <Button size="sm" variant="danger" disabled={Boolean(batchBusy) || !form.failure_reason?.trim()}
                            onClick={() => handleReconcile(batch, "failed")}>Record failure</Button>
                        </details>
                      </div>
                    )}

                    {batch.failure_reason && (
                      <div className="text-ux-caption text-orac-danger-text">
                        Failure recorded (posted=false): {batch.failure_reason}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="mt-5 border-t border-orac-border pt-4">
        <h3 className="text-ux-body font-semibold text-orac-text-primary">
          Recent issued invoices ({invoices.length} on file)
        </h3>
        {invoices.length === 0 ? (
          <p className="mt-2 text-ux-caption text-orac-text-muted">No issued invoices available for parallel comparison.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {invoices.slice(0, 5).map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-orac-border bg-orac-surface-muted px-3.5 py-2.5">
                <div>
                  <span className="font-semibold text-ux-body text-orac-text-primary">{inv.invoice_number || inv.id}</span>
                  <span className="ml-2 text-ux-caption text-orac-text-muted">{inv.currency || eligibleInvoices.find(row => row.invoice_id === inv.id)?.currency || "Currency unrecorded"} {amount(inv.total_amount)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-md border border-orac-border bg-orac-surface px-2 py-0.5 text-ux-caption text-orac-text-secondary">
                    Review Mode: Parallel
                  </span>
                  <span className="text-ux-caption font-medium text-orac-text-muted">
                    {inv.generated_at || inv.issued_at || inv.created_at ? new Date(inv.generated_at || inv.issued_at || inv.created_at).toLocaleDateString("en-GB", { timeZone: "Africa/Harare" }) : "Date unrecorded"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
