import React, { useCallback, useEffect, useState } from "react";
import Button from "./ui/Button.jsx";
import Badge from "./ui/Badge.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import DataTable from "./DataTable.jsx";
import PriceListImport from "./PriceListImport.jsx";
import { rateBooks } from "../api/client.js";
import { describePriceListChange, versionInUse } from "../priceListModel.js";
import { formatAmount } from "../quoteModel.js";

const BOOK_KIND_LABELS = {
  commercial_selling: "Commercial Selling Rates",
  internal_cost: "Internal Cost Models",
  payroll_wage: "Technician Payroll Wages"
};

const STATUS_TONE = {
  draft: "warning",
  reviewed: "info",
  published: "success",
  superseded: "neutral"
};

const EMPTY_FORM = {
  book_code: "STD-COMM-2026",
  book_kind: "commercial_selling",
  title: "",
  scope: "default",
  client_id: "",
  effective_from: new Date().toISOString().slice(0, 10),
  item_key: "Fitter",
  description: "Mechanical fitting & site maintenance",
  pricing_basis: "hourly",
  unit_of_measure: "hours",
  unit_rate: "14.00",
  ot_15_multiplier: "1.0",
  ot_20_multiplier: "1.0"
};

export default function RateBooksPanel({ user, clients = [] }) {
  const [books, setBooks] = useState([]);
  const [policy, setPolicy] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busyId, setBusyId] = useState("");

  const canManage = ["Admin", "Finance"].includes(user?.role);
  const canViewInternal = ["Admin", "Finance", "Management"].includes(user?.role);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [listRes, polRes] = await Promise.all([
        rateBooks.list(kindFilter !== "all" ? { book_kind: kindFilter } : {}),
        rateBooks.policyVerification()
      ]);
      const bookRows = Array.isArray(listRes) ? listRes : (Array.isArray(listRes?.data) ? listRes.data : []);
      setBooks(bookRows);
      setPolicy(polRes?.data || polRes || null);
    } catch (err) {
      setError(err.message || "Unable to load versioned rate books.");
    } finally {
      setLoading(false);
    }
  }, [kindFilter]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreateDraft(e) {
    e.preventDefault();
    if (!canManage || busyId) return;
    setBusyId("create");
    setError("");
    setNotice("");
    try {
      const payload = {
        book_code: form.book_code,
        book_kind: form.book_kind,
        title: form.title || `${BOOK_KIND_LABELS[form.book_kind]} (${form.effective_from})`,
        scope: form.book_kind === "commercial_selling" ? form.scope : "default",
        ...(form.book_kind === "commercial_selling" && form.scope === "client" ? { client_id: form.client_id } : {}),
        currency: "USD",
        effective_from: form.effective_from,
        entries: [{
          item_key: form.item_key,
          trade_or_category: form.item_key,
          description: form.description,
          pricing_basis: form.pricing_basis,
          unit_of_measure: form.unit_of_measure,
          unit_rate: Number(form.unit_rate),
          ...(form.book_kind === "commercial_selling"
            ? { ot_15_multiplier: 1, ot_20_multiplier: 1 }
            : { ot_15_multiplier: Number(form.ot_15_multiplier || 1.5), ot_20_multiplier: Number(form.ot_20_multiplier || 2.0) })
        }]
      };
      const res = await rateBooks.createDraft(payload);
      const createdBook = res?.data || res;
      setNotice(`Draft created: ${createdBook.book_code} v${createdBook.version_number} (${createdBook.status}). Historical quotes and issued invoices remain unchanged.`);
      setShowForm(false);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      setError(err.message || "Failed to create rate book draft.");
    } finally {
      setBusyId("");
    }
  }

  async function handleReview(book) {
    if (!canManage || busyId) return;
    setBusyId(book.id);
    setError("");
    setNotice("");
    try {
      await rateBooks.review(book.id, "Finance independent rate review completed.");
      setNotice(`${book.book_code} v${book.version_number} marked reviewed.`);
      await load();
    } catch (err) {
      setError(err.message || "Review failed.");
    } finally {
      setBusyId("");
    }
  }

  async function handlePublish(book) {
    if (!canManage || busyId) return;
    setBusyId(book.id);
    setError("");
    setNotice("");
    try {
      await rateBooks.publish(book.id, "Published after independent review. Old issued invoices preserved.");
      setNotice(`${book.book_code} v${book.version_number} published. Existing quotes and issued invoices were not modified.`);
      await load();
    } catch (err) {
      setError(err.message || "Publish failed.");
    } finally {
      setBusyId("");
    }
  }

  const columns = [
    "Versioned Rate Book",
    "Model Layer",
    "Effective Window",
    "Entries (USD)",
    "Lifecycle & Controls",
    "Actions"
  ];

  const renderEntry = (row, e) => (
    <div key={`${e.item_key}-${e.pricing_basis}-${e.unit_of_measure}`}>
      {e.item_key} ({e.pricing_basis}): USD {formatAmount(e.unit_rate)}/{e.unit_of_measure}
      {row.book_kind !== "commercial_selling" ? ` \u00b7 OT ${e.ot_15_multiplier}x/${e.ot_20_multiplier}x` : " \u00b7 OT 1.0x"}
    </div>
  );

  const renderRateBookRow = (row) => (
    <tr key={row.id} className="border-t border-orac-border-default">
      <td className="px-4 py-3 align-top">
        <div className="font-semibold text-orac-text-primary">{row.book_code} {"\u00b7"} v{row.version_number}</div>
        <div className="text-ux-caption text-orac-text-muted">{row.title}</div>
      </td>
      <td className="px-4 py-3 align-top space-y-1">
        <Badge tone={row.book_kind === "commercial_selling" ? "info" : "neutral"}>
          {BOOK_KIND_LABELS[row.book_kind] || row.book_kind}
        </Badge>
        <div className="text-ux-caption text-orac-text-muted">
          {row.scope === "client" ? `Client: ${clients.find((c) => c.id === row.client_id)?.name || row.client_id}` : "Company Default"}
        </div>
      </td>
      <td className="px-4 py-3 align-top">
        <span className="text-ux-caption text-orac-text-secondary">
          {row.effective_from}{row.effective_to ? ` to ${row.effective_to}` : " onwards"}
        </span>
      </td>
      <td className="px-4 py-3 align-top space-y-0.5 text-ux-caption text-orac-text-primary">
        {(row.entries || []).slice(0, 3).map((e) => renderEntry(row, e))}
        {(row.entries || []).length > 3 && (
          <details>
            <summary className="min-h-11 cursor-pointer py-2.5 font-medium">Show all {row.entries.length} items</summary>
            <div className="max-h-72 space-y-0.5 overflow-y-auto">{row.entries.slice(3).map((e) => renderEntry(row, e))}</div>
          </details>
        )}
        {["draft", "reviewed"].includes(row.status) && <p className="font-medium text-orac-warning-text">{describePriceListChange(versionInUse(books, row), row)}</p>}
      </td>
      <td className="px-4 py-3 align-top space-y-1">
        <Badge tone={STATUS_TONE[row.status] || "neutral"}>{row.status}</Badge>
        {row.reviewed_by && (
          <div className="text-ux-caption text-orac-text-muted">Reviewed: {row.reviewed_by}</div>
        )}
      </td>
      <td className="px-4 py-3 align-top">
        <div className="flex flex-wrap gap-1.5">
          {canManage && row.status === "draft" && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busyId === row.id}
              onClick={() => handleReview(row)}
            >
              {busyId === row.id ? "Reviewing..." : "Review"}
            </Button>
          )}
          {canManage && row.status === "reviewed" && (
            <Button
              size="sm"
              variant="primary"
              disabled={busyId === row.id}
              onClick={() => handlePublish(row)}
            >
              {busyId === row.id ? "Publishing..." : "Publish"}
            </Button>
          )}
        </div>
      </td>
    </tr>
  );

  return (
    <section
      id="rate-books"
      aria-labelledby="rate-books-heading"
      data-evidence="wave3-rate-books-panel"
      className="rounded-xl border border-orac-border bg-orac-surface p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-orac-border pb-4">
        <div>
          <h2 id="rate-books-heading" className="text-ux-title font-semibold text-orac-text-primary">
            Versioned Commercial Rates, Internal Costing & Wage Schedules
          </h2>
          <p className="mt-1 text-ux-secondary text-orac-text-secondary">
            Commercial selling rates, internal cost models, and payroll wage schedules are versioned independently. Publishing supersedes prior versions without altering old issued invoices.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Filter rate book model layer"
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            className="w-48"
          >
            <option value="all">All Visible Models</option>
            <option value="commercial_selling">Commercial Selling</option>
            {canViewInternal && <option value="internal_cost">Internal Cost</option>}
            {canViewInternal && <option value="payroll_wage">Payroll Wage</option>}
          </Select>
          {canManage && (
            <Button variant="secondary" size="sm" aria-expanded={showImport} onClick={() => setShowImport((v) => !v)}>
              {showImport ? "Close import" : "Import a price list"}
            </Button>
          )}
          {canManage && (
            <Button
              variant={showForm ? "secondary" : "primary"}
              size="sm"
              onClick={() => setShowForm((v) => !v)}
            >
              {showForm ? "Cancel Draft" : "New Rate Version"}
            </Button>
          )}
        </div>
      </div>

      {notice && (
        <div role="status" className="mt-3 rounded-lg border border-orac-success-border bg-orac-success-bg px-4 py-2.5 text-ux-body text-orac-success-text">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="mt-3 rounded-lg border border-orac-danger-border bg-orac-danger-bg px-4 py-2.5 text-ux-body text-orac-danger-text">
          {error}
        </div>
      )}

      {policy && (
        <div data-evidence="rate-books-policy-summary" className="mt-4 grid gap-2 rounded-lg border border-orac-border bg-orac-surface-muted p-3 text-ux-caption text-orac-text-secondary sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <span className="font-semibold text-orac-text-primary">Fixed / Min-Hours:</span> Indivisible, Supervisor completion bound
          </div>
          <div>
            <span className="font-semibold text-orac-text-primary">Client Overtime:</span> Normal agreed rate (1.0x); multipliers payroll-only
          </div>
          <div>
            <span className="font-semibold text-orac-text-primary">Overlap Guard:</span> Concurrent register overlaps block release
          </div>
          <div>
            <span className="font-semibold text-orac-text-primary">History Protection:</span> New versions never mutate issued invoices
          </div>
        </div>
      )}

      {showImport && canManage && (
        <PriceListImport clients={clients} onSaved={(message) => { setShowImport(false); setError(""); setNotice(message); load(); }} />
      )}

      {showForm && canManage && (
        <form onSubmit={handleCreateDraft} className="mt-4 space-y-4 rounded-xl border border-orac-border bg-orac-surface-muted p-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field id="rb-kind" label="Model Layer" required>
              <Select
                id="rb-kind"
                value={form.book_kind}
                onChange={(e) => {
                  const nextKind = e.target.value;
                  setForm((p) => ({
                    ...p,
                    book_kind: nextKind,
                    scope: nextKind === "commercial_selling" ? p.scope : "default",
                    ot_15_multiplier: nextKind === "commercial_selling" ? "1.0" : "1.5",
                    ot_20_multiplier: nextKind === "commercial_selling" ? "1.0" : "2.0"
                  }));
                }}
              >
                <option value="commercial_selling">Commercial Selling Rate</option>
                <option value="internal_cost">Internal Cost Model</option>
                <option value="payroll_wage">Technician Payroll Wage</option>
              </Select>
            </Field>
            <Field id="rb-code" label="Book Code" required>
              <Input id="rb-code" value={form.book_code} onChange={(e) => setForm((p) => ({ ...p, book_code: e.target.value }))} required />
            </Field>
            <Field id="rb-title" label="Version Title" required>
              <Input id="rb-title" placeholder="e.g. FY2026 Q2 Commercial Schedule" value={form.title} onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))} required />
            </Field>
            <Field id="rb-effective" label="Effective From" required>
              <Input id="rb-effective" type="date" value={form.effective_from} onChange={(e) => setForm((p) => ({ ...p, effective_from: e.target.value }))} required />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {form.book_kind === "commercial_selling" && (
              <>
                <Field id="rb-scope" label="Applicability">
                  <Select id="rb-scope" value={form.scope} onChange={(e) => setForm((p) => ({ ...p, scope: e.target.value }))}>
                    <option value="default">Company Default</option>
                    <option value="client">Client Specific</option>
                  </Select>
                </Field>
                {form.scope === "client" && (
                  <Field id="rb-client" label="Client" required>
                    <Select id="rb-client" value={form.client_id} onChange={(e) => setForm((p) => ({ ...p, client_id: e.target.value }))} required>
                      <option value="">Select client...</option>
                      {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </Select>
                  </Field>
                )}
              </>
            )}
            <Field id="rb-item-key" label="Trade / Item Key" required>
              <Input id="rb-item-key" value={form.item_key} onChange={(e) => setForm((p) => ({ ...p, item_key: e.target.value }))} required />
            </Field>
            <Field id="rb-basis" label="Pricing Basis" required>
              <Select id="rb-basis" value={form.pricing_basis} onChange={(e) => setForm((p) => ({ ...p, pricing_basis: e.target.value }))}>
                <option value="hourly">hourly</option>
                <option value="minimum_hours">minimum_hours</option>
                <option value="fixed">fixed</option>
                <option value="material">material</option>
              </Select>
            </Field>
            <Field id="rb-rate" label="Unit Rate (USD)" required>
              <Input id="rb-rate" type="number" step="0.01" min="0.01" value={form.unit_rate} onChange={(e) => setForm((p) => ({ ...p, unit_rate: e.target.value }))} required />
            </Field>
            <Field id="rb-desc" label="Line Description" required>
              <Input id="rb-desc" value={form.description} onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))} required />
            </Field>
          </div>

          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" disabled={busyId === "create"}>
              {busyId === "create" ? "Saving Draft..." : "Create Versioned Draft"}
            </Button>
          </div>
        </form>
      )}

      <div className="mt-4">
        <DataTable
          columns={columns}
          rows={books}
          renderRow={renderRateBookRow}
          emptyText={loading ? "Loading rate books..." : "No versioned rate books created yet."}
        />
      </div>
    </section>
  );
}
