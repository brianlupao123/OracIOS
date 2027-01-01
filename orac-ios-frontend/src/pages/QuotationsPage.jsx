import { quotationPreview, draftTaxNote } from "../lib/quotationPreview.js";
import Select from "../components/ui/Select.jsx";
import DownloadListButton from "../components/DownloadListButton.jsx";
import { createdDay, indexLines, quotationColumns, quoteAmount, selectQuotes } from "../lib/quotationRegister.js";
import { QUOTE_STATUSES, quoteStatusLabel } from "../quoteModel.js";
import RecordClientPoForm from "../components/RecordClientPoForm.jsx";
import PastelReferenceForm from "../components/PastelReferenceForm.jsx";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { admin, assistant, collections, communications, documents, quotes as quotesApi } from "../api/client.js";
import { clientLabel, quotationEmailHeading } from "../clientNames.js";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import Modal from "../components/Modal.jsx";
import RecordAnalysisModal from "../components/RecordAnalysisModal.jsx";
import EmailPreviewModal from "../components/EmailPreviewModal.jsx";
import QuotationEmailRecovery from "../components/QuotationEmailRecovery.jsx";
import { submitQuotationEmail } from "../quotationEmailFlow.js";
import StatusBadge from "../components/StatusBadge.jsx";
import { ICONS } from "../components/icons.jsx";
import { ErrorBanner, PageEmptyState, PageLoadingSkeleton } from "../components/PageStates.jsx";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import QuoteItemPicker from "../components/QuoteItemPicker.jsx";
import { v5CommercialEnabled } from "../v5CommercialFlags.js";
import { recordAnalysisVisible } from "../recordAnalysisFlags.js";
import { formatDateTime } from "../lib/format.js";
import { leadReference, leadSearchFields, leadTypeLabel, newestLeadsFirst } from "../lib/leadInbox.js";
import {
  EMPTY_QUOTE_LINE, formatAmount, formatUSD, buildCreateQuotePayload, buildRevisionPayload, buildUpdateQuotePayload, canApproveQuote, canCreateQuote, canDispatchQuote, canSendQuote,
  applyQuoteItem, chooseOtherItem, clientNamed, matchRequestedItems, priceSourceLabel, unitDiffers,
  lineTotal, prefillFromLead, quoteActionsFor, validateQuoteForm,
  CANONICAL_UNITS_OF_MEASURE, COST_TYPES, ITEM_TYPES, TAX_STATUSES, PROVISIONAL_VAT_NOTICE, calculateQuoteBreakdown
} from "../quoteModel.js";

// Sales quotation workflow: create a Draft (optionally starting from an
// accepted lead), edit its lines while still Draft, send it, or cancel it.
// Every write goes through the server (createQuote / updateQuote / cancelQuote
// / transition), which is the sole authority on the lifecycle, permissions
// and tenancy - this page only decides which buttons make sense to show.
//
const QUOTATION_PAGE_SIZE = 8;

const emptyForm = () => ({
  client_id: "",
  equipment_tag_id: "",
  currency: "USD",
  tax_status: "provisional",
  applied_tax_rate: 0.15,
  discount_percent: 0,
  validity_days: 30,
  scope_summary: "",
  assumptions: "",
  work_packages: [{ id: "wp_01", code: "WP-01", title: "General Scope", name: "General Scope", sequence: 1 }],
  lines: [{ ...EMPTY_QUOTE_LINE }]
});

function QuoteEvidenceSummary({ quote, clientName }) {
  const acceptance = quote.amended_po_evidence;
  return (
    <dl className="mt-4 grid gap-x-4 gap-y-2 border-t border-orac-border-default pt-3 text-xs text-orac-text-secondary sm:grid-cols-2" data-evidence="quote-summary">
      <div><dt className="font-medium text-orac-text-primary">Quote record</dt><dd>{quote.id}</dd></div>
      <div><dt className="font-medium text-orac-text-primary">Client record</dt><dd>{clientName(quote.client_id)}</dd></div>
      {quote.source_lead_id && <div><dt className="font-medium text-orac-text-primary">Source lead</dt><dd>{quote.source_lead_id}</dd></div>}
      {quote.revision_of_quote_id && <div><dt className="font-medium text-orac-text-primary">Revision of</dt><dd>{quote.revision_of_quote_id}</dd></div>}
      {acceptance && <div><dt className="font-medium text-orac-text-primary">Client acceptance evidence</dt><dd>{acceptance.evidence_reference || "Reference not recorded"}{acceptance.accepted_on ? ` on ${acceptance.accepted_on}` : ""}</dd></div>}
      {quote.commercial_acceptance_status && <div><dt className="font-medium text-orac-text-primary">Commercial state</dt><dd>{quote.commercial_acceptance_status.replaceAll("_", " ")}</dd></div>}
      {!quote.revision_of_quote_id && !acceptance && !quote.commercial_acceptance_status && <div><dt className="font-medium text-orac-text-primary">Evidence position</dt><dd>No revision or client-acceptance evidence recorded on this quote.</dd></div>}
    </dl>
  );
}

// Each line with its price and where that price came from, so the question can be answered from the screen.
function QuoteLineSources({ lines }) {
  if (!lines.length) return null;
  return (
    <ul aria-label="Lines and price sources" className="mb-3 divide-y divide-orac-border-default rounded-md border border-orac-border-default text-ux-body" data-evidence="quote-line-sources">
      {lines.map((line) => (
        <li key={line.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-3 py-2">
          <span>{line.item_code && <span className="font-mono">{line.item_code} </span>}{line.description}</span>
          <span>{line.quantity} {line.unit_of_measure}{line.unit_price === undefined ? "" : ` × ${formatUSD(line.unit_price)}`}</span>
          {priceSourceLabel(line) && <span className="w-full text-ux-secondary text-orac-text-secondary">{priceSourceLabel(line)}</span>}
        </li>
      ))}
    </ul>
  );
}

export default function QuotationsPage({ user }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [quoteList, setQuoteList] = useState([]);
  const [lineItems, setLineItems] = useState([]);
  const [leads, setLeads] = useState([]);
  const [clients, setClients] = useState([]);
  const [companyProfile, setCompanyProfile] = useState(null);
  const [itemOptions, setItemOptions] = useState([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemError, setItemError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [leadLoadError, setLeadLoadError] = useState("");
  const [leadHandoffError, setLeadHandoffError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState("");

  const [modalMode, setModalMode] = useState(""); // "" | "create" | "edit" | "revise"
  const [editingId, setEditingId] = useState("");
  const [form, setForm] = useState(emptyForm());
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [acceptanceQuote, setAcceptanceQuote] = useState(null);
  const [acceptance, setAcceptance] = useState({ evidence_reference: "", evidence_channel: "amended_po", accepted_on: "", notes: "" });
  const [acceptanceError, setAcceptanceError] = useState("");
  const [analysis, setAnalysis] = useState(null);
  const [analysisError, setAnalysisError] = useState("");
  const [analysisBusyId, setAnalysisBusyId] = useState("");
  const [approvalExceptionQuote, setApprovalExceptionQuote] = useState(null);
  const [approvalExceptionReason, setApprovalExceptionReason] = useState("");
  const [approvalExceptionError, setApprovalExceptionError] = useState("");
  const filterMode = searchParams.get("view") || "all";
  const record = searchParams.get("record") || "";
  const [expanded, setExpanded] = useState(() => new Set(record ? [record] : []));
  useEffect(() => {
    if (record) setExpanded(new Set([record]));
  }, [record]);
  const [loadFailed, setLoadFailed] = useState(false);
  const status = searchParams.get("status") || "";
  const from = searchParams.get("from") || "";
  const to = searchParams.get("to") || "";
  const order = searchParams.get("order") || "newest";
  const [dateFiltersOpen, setDateFiltersOpen] = useState(false);
  const invalidRange = Boolean(from && to && from > to);
  function changeCriteria(key, value) {
    const params = new URLSearchParams(searchParams);
    params.delete("record");
    if (value) params.set(key, value);
    else params.delete(key);
    setRegisterPage(1);
    setSearchParams(params, { replace: true });
  }
  function toggleRecord(id) {
    setExpanded(previous => {
      const updated = new Set(previous);
      if (updated.has(id)) updated.delete(id);
      else updated.add(id);
      return updated;
    });
  }
  const [registerSearch, setRegisterSearch] = useState("");
  const [registerPage, setRegisterPage] = useState(1);
  const [emailPreviewQuote, setEmailPreviewQuote] = useState(null);
  const [emailOptions, setEmailOptions] = useState([]);
  const [selectedRecipient, setSelectedRecipient] = useState("");
  const [recipientMessage, setRecipientMessage] = useState("");
  const pendingQuoteStatus = useRef(new Map());
  const formErrorRef = useRef(null);
  const isManagement = user?.role === "Management";
  const userCanCreateQuote = canCreateQuote(user?.role);
  const v5Visible = v5CommercialEnabled() && ["Sales", "Admin"].includes(user.role);
  const analysisVisible = recordAnalysisVisible();

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setLeadLoadError("");
    try {
      const [quotesData, linesData, leadsData, clientsData, profileData] = await Promise.all([
        collections.list("quotes"),
        collections.list("quote_lines"),
        collections.list("leads").catch(() => {
          setLeadLoadError("Could not load leads. Try again before drafting from a lead.");
          return [];
        }),
        collections.list("clients"),
        admin.getCompanyProfile().catch(() => null)
      ]);
      if (![quotesData, linesData, clientsData].every(Array.isArray)) throw new Error("Incomplete register response. Please retry.");
      setLoadFailed(false);
      setQuoteList(quotesData);
      setLineItems(Array.isArray(linesData) ? linesData : []);
      setLeads(Array.isArray(leadsData) ? leadsData : []);
      setClients(Array.isArray(clientsData) ? clientsData : []);
      setCompanyProfile(profileData);
    } catch (err) {
      setLoadFailed(true);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const clientName = useCallback((clientId) => clientLabel(clients, clientId), [clients]);
  const groupedLines = useMemo(() => indexLines(lineItems), [lineItems]);
  const linesFor = useCallback((quoteId) => groupedLines.get(quoteId) || [], [groupedLines]);

  // The item list depends on the client, because a client can have its own prices. The server works it out.
  useEffect(() => {
    if (!modalMode) return undefined;
    let current = true;
    setItemsLoading(true);
    setItemError("");
    quotesApi.itemOptions(form.client_id).then((items) => {
      if (!current) return;
      const list = Array.isArray(items) ? items : [];
      setItemOptions(list);
      if (modalMode === "create") setForm((draft) => ({ ...draft, lines: matchRequestedItems(draft.lines, list) }));
    }).catch(() => {
      if (!current) return;
      setItemOptions([]);
      setItemError("The item list could not be loaded. You can still choose Other and type each line.");
    }).finally(() => { if (current) setItemsLoading(false); });
    return () => { current = false; };
  }, [modalMode, form.client_id]);

  const quoteTaxPreview = quotationPreview(companyProfile, form, import.meta.env.PROD);

  const quotesByLead = useMemo(() => {
    const linked = new Map();
    for (const quote of quoteList) {
      if (quote.source_lead_id && !["Cancelled", "Superseded"].includes(quote.status)) {
        const previous = linked.get(quote.source_lead_id);
        if (!previous || String(quote.created_at || "") > String(previous.created_at || "")) linked.set(quote.source_lead_id, quote);
      }
    }
    return linked;
  }, [quoteList]);
  const openLeads = useMemo(() => leads.filter((lead) => lead.status === "New" && !quotesByLead.has(lead.id)), [leads, quotesByLead]);

  const openCreate = useCallback((lead) => {
    setLeadHandoffError("");
    if (analysisVisible && lead?.client_id && !clients.some((client) => client.id === lead.client_id)) {
      setLeadHandoffError("The client for this lead is unavailable. Confirm the lead and client before drafting a quotation.");
      return;
    }
    setModalMode("create");
    setEditingId("");
    if (lead) {
      const matched = lead.client_id ? null : clientNamed(clients, lead.company_name);
      setForm({
        ...emptyForm(), ...prefillFromLead(lead, { linkSource: analysisVisible }), mine_site_name: lead.mine_site || "", request: lead,
        ...(lead.client_id ? {} : { scope_summary: String(lead.service_need || "").slice(0, 2000) }),
        ...(matched ? { client_id: matched.id, client_matched: true } : {}),
        ...(analysisVisible && !lead.client_id ? { unlinked_lead_id: lead.id } : {})
      });
    } else {
      setForm(emptyForm());
    }
    setFormError("");
  }, [analysisVisible, clients]);

  useEffect(() => {
    const leadId = searchParams.get("lead");
    if (!leadId || loading || error || leadLoadError || modalMode || loadFailed) return;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("lead");
    setSearchParams(nextParams, { replace: true });
    if (!userCanCreateQuote || !analysisVisible) {
      setLeadHandoffError("Drafting a linked quotation is unavailable for this session.");
      return;
    }
    const existing = quotesByLead.get(leadId);
    if (existing) {
      showSavedQuote(existing.id);
      setNotice("Quotation " + (existing.quote_number || existing.id) + " already links to this lead. Continue with that quotation below.");
      return;
    }
    const lead = openLeads.find((item) => item.id === leadId);
    if (!lead?.client_id) {
      setLeadHandoffError("This lead is unavailable or has no linked client. Check the converted request before drafting.");
      return;
    }
    openCreate(lead);
  }, [searchParams, setSearchParams, loading, error, leadLoadError, modalMode, userCanCreateQuote, analysisVisible, quotesByLead, openLeads, openCreate]);

  // Edit changes a draft. Revise opens the same form on a quotation already sent, and saves a new version of it.
  function openEdit(quote, mode = "edit") {
    setModalMode(mode);
    setEditingId(quote.id);
    const existingLines = linesFor(quote.id);
    setForm({
      client_id: quote.client_id || "",
      equipment_tag_id: quote.equipment_tag_id || "",
      source_lead_id: quote.source_lead_id || "",
      mine_site_name: quote.mine_site_name || leads.find((lead) => lead.id === quote.source_lead_id && lead.client_id === quote.client_id)?.mine_site || "",
      currency: quote.currency || "USD",
      tax_status: quote.tax_status || "provisional",
      applied_tax_rate: quote.applied_tax_rate ?? 0.15,
      discount_percent: quote.discount_percent || 0,
      validity_days: quote.validity_days || 30,
      scope_summary: quote.scope_summary || "",
      assumptions: quote.assumptions || "",
      work_packages: quote.work_packages && quote.work_packages.length > 0 ? quote.work_packages.map((wp) => ({ ...wp, title: wp.title || wp.name, name: wp.name || wp.title })) : [{ id: "wp_01", code: "WP-01", title: "General Scope", name: "General Scope", sequence: 1 }],
      lines: existingLines.length > 0 ? existingLines.map((line) => ({
        description: line.description || "",
        rate_item_key: line.rate_item_key || "",
        rate_source_line_id: line.rate_book_version_id ? line.id : "",
        item_source_type: line.item_source_type || "other",
        item_source_id: line.item_source_id || "",
        item_code: line.item_code || "",
        quantity: line.quantity ?? 1,
        unit_price: line.unit_price ?? 0,
        unit_of_measure: line.unit_of_measure || "each",
        cost_type: line.cost_type || "material",
        resource_role: line.resource_role || "",
        work_package_id: line.work_package_id || "wp_01",
        item_type: line.item_type || "standard",
        pricing_basis: line.pricing_basis || "",
        planned_hours: line.planned_hours ?? null
      })) : [{ ...EMPTY_QUOTE_LINE }],
      revision_reason: "",
      revising: mode === "revise" ? quote.quote_number || quote.id : ""
    });
    setFormError("");
  }

  function closeModal() {
    setModalMode("");
    setEditingId("");
    setFormError("");
  }

  async function recordAcceptance(event) {
    event.preventDefault();
    if (acceptance.evidence_reference.trim().length < 3 || !acceptance.accepted_on) { setAcceptanceError("Evidence reference and acceptance date are required."); return; }
    setSaving(true); setAcceptanceError("");
    try {
      await quotesApi.recordAmendedPoEvidence(acceptanceQuote.id, { ...acceptance, evidence_reference: acceptance.evidence_reference.trim(), notes: acceptance.notes.trim() || undefined });
      setNotice("Client acceptance evidence was recorded.");
      setAcceptanceQuote(null);
      await load();
    } catch (err) { setAcceptanceError(err.message); } finally { setSaving(false); }
  }

  function changeLine(index, change) {
    setForm((current) => ({ ...current, lines: current.lines.map((line, i) => (i === index ? change(line) : line)) }));
  }

  function updateLine(index, field, value) {
    setForm((current) => {
      const lines = current.lines.map((line, i) => (i === index ? { ...line, [field]: value } : line));
      return { ...current, lines };
    });
  }

  function addWorkPackage() {
    const nextNum = form.work_packages.length + 1;
    const nextId = `wp_${String(nextNum).padStart(2, "0")}`;
    setForm((current) => ({
      ...current,
      work_packages: [...current.work_packages, { id: nextId, code: `WP-${String(nextNum).padStart(2, "0")}`, title: `Work Package ${nextNum}`, name: `Work Package ${nextNum}`, sequence: nextNum }]
    }));
  }

  function updateWorkPackage(id, val) {
    setForm((current) => ({
      ...current,
      work_packages: current.work_packages.map((wp) => (wp.id === id ? { ...wp, title: val, name: val } : wp))
    }));
  }

  function addLine(wpId) {
    const defaultWp = wpId || form.work_packages[0]?.id || "wp_01";
    setForm((current) => ({
      ...current,
      lines: [...current.lines, { ...EMPTY_QUOTE_LINE, work_package_id: defaultWp }]
    }));
  }

  function removeLine(index) {
    setForm((current) => ({ ...current, lines: current.lines.filter((_, i) => i !== index) }));
  }

  useEffect(() => {
    if (formError) formErrorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [formError]);

  async function submitForm(event) {
    event.preventDefault();
    if (saving) return;
    const draft = quoteTaxPreview.controlled
      ? { ...form, tax_status: quoteTaxPreview.status, applied_tax_rate: quoteTaxPreview.rate }
      : form;
    const message = validateQuoteForm(form)
      || (modalMode === "revise" && String(form.revision_reason || "").trim().length < 3 ? "Say why the quotation is being revised." : "");
    if (message) { setFormError(message); return; }
    setSaving(true);
    setFormError("");
    try {
      if (modalMode === "create") {
        const payload = buildCreateQuotePayload(draft);
        const saved = await quotesApi.create(payload);
        if (saved?.id) showSavedQuote(saved.id);
        if (payload.source_lead_id && saved?.source_lead_id !== payload.source_lead_id) {
          setNotice("");
          setLeadHandoffError("The draft was saved, but the source link could not be confirmed. Review the saved quotation before creating another.");
        } else {
          setNotice(payload.source_lead_id ? "Linked draft quotation created." : "Draft quotation created.");
        }
      } else if (modalMode === "revise") {
        const saved = await quotesApi.createRevision(editingId, buildRevisionPayload(form));
        if (saved?.id) showSavedQuote(saved.id);
        setNotice(`Revision ${saved?.quote_number || ""} was saved as a new draft. ${form.revising} is unchanged.`);
      } else {
        await quotesApi.update(editingId, buildUpdateQuotePayload(draft));
        setNotice("Draft quotation updated.");
      }
      closeModal();
      await load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function sendQuote(quote) {
    setEmailOptions([]);
    setSelectedRecipient("");
    setRecipientMessage("");
    const pending = pendingQuoteStatus.current.get(quote.id);
    if (!pending) {
      setBusyId(quote.id);
      setError("");
      try {
        const options = await communications.quotationRecipients(quote.id);
        setEmailOptions(options);
        if (!options.length) setRecipientMessage("No eligible recipient is available. Ask Admin to check the client contact and approved pilot recipients.");
      } catch (err) {
        setError(err.message || "Could not verify the quotation recipient.");
        return;
      } finally {
        setBusyId("");
      }
    }
    setEmailPreviewQuote(quote);
  }

  const pendingSend = pendingQuoteStatus.current.get(emailPreviewQuote?.id);
  const previewRecipient = pendingSend?.recipientEmail || selectedRecipient;

  async function confirmSendQuote() {
    const quote = emailPreviewQuote;
    if (!quote) return;
    setBusyId(quote.id);
    setError("");
    setNotice("");
    try {
      const client = clients.find((c) => c.id === quote.client_id);
      const recipientEmail = previewRecipient;
      if (!recipientEmail && !pendingQuoteStatus.current.has(quote.id)) {
        throw new Error("Set a valid quotation contact on the client record before sending.");
      }

      const { subject, greeting } = quotationEmailHeading(quote, client);
      const body = [
        greeting,
        "",
        `Please find attached Quotation ${quote.quote_number || quote.id} for your review.`,
        "",
        quote.scope_summary ? `Scope: ${quote.scope_summary}` : "",
        `Validity: ${quote.validity_days || 30} days from issue date.`,
        "",
        "Should you have any queries or require further clarification, please do not hesitate to contact us.",
        "",
        "Kind regards,",
        "ORAC Systems (Pvt) Ltd",
        "Industrial Equipment Solutions"
      ].filter(Boolean).join("\n");

      const sendResult = await submitQuotationEmail({
        payload: {
          quote_id: quote.id,
          recipient_email: recipientEmail,
          recipient_name: client?.name || quote.client_name || "",
          subject,
          body
        },
        pending: pendingQuoteStatus.current,
        send: communications.sendQuotationPdf,
        markSent: (quoteId, evidenceId) => quotesApi.transition(quoteId, "Sent", { send_evidence_id: evidenceId })
      });

      setEmailPreviewQuote(null);
      setNotice(sendResult.status === "dry_run"
        ? "Dry run complete. No email was sent. The quotation status is unchanged."
        : `${quote.quote_number || quote.id} marked Sent. The mail server accepted the email. Inbox receipt is recorded separately.`);
      await load();
    } catch (err) {
      setError(err.message || "Failed to send quotation email.");
      throw err;
    } finally {
      setBusyId("");
    }
  }

  async function cancelQuote(quote) {
    setBusyId(quote.id);
    setError("");
    setNotice("");
    try {
      await quotesApi.cancel(quote.id);
      setNotice(`${quote.quote_number || quote.id} was cancelled.`);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }

  async function approveQuote(quote, approvalExceptionReason = "") {
    setBusyId(quote.id);
    setError("");
    setNotice("");
    try {
      if (approvalExceptionReason) {
        await quotesApi.transition(quote.id, "Approved_Pending_PO", { approval_exception_reason: approvalExceptionReason });
      } else {
        await quotesApi.transition(quote.id, "Approved_Pending_PO");
      }
      setNotice(`${quote.quote_number || quote.id} was approved.`);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }

  function requestApproval(quote) {
    if (user.role === "Admin" && quote.sent_by === user.id) {
      setApprovalExceptionQuote(quote);
      setApprovalExceptionReason("");
      setApprovalExceptionError("");
      return;
    }
    approveQuote(quote);
  }

  async function submitApprovalException(event) {
    event.preventDefault();
    const reason = approvalExceptionReason.trim();
    if (reason.length < 10) {
      setApprovalExceptionError("Record why Sales could not complete this approval (at least 10 characters).");
      return;
    }
    const quote = approvalExceptionQuote;
    setApprovalExceptionQuote(null);
    await approveQuote(quote, reason);
  }

  
  async function dispatchQuote(quote) {
    setBusyId(quote.id);
    setError("");
    setNotice("");
    try {
      await quotesApi.transition(quote.id, "Field_Dispatch");
      setNotice(`${quote.quote_number || quote.id} was dispatched to the field.`);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }

  async function analyzeQuote(quote) {
    setAnalysisBusyId(quote.id);
    setAnalysisError("");
    try {
      setAnalysis(await assistant.recordAnalysis("quote", quote.id));
    } catch (err) {
      setAnalysisError(err.message);
    } finally {
      setAnalysisBusyId("");
    }
  }

  const requiresManagementApproval = (q) => {
    const totalCents = Number.isInteger(q.grand_total_cents) ? q.grand_total_cents : Math.round(Number(q.total_amount || 0) * 100);
    const hasDiscount = Number(q.discount_percent || 0) > 0;
    return totalCents > 500000 || hasDiscount;
  };

  const showingLeads = userCanCreateQuote && filterMode === "leads";
  const showingPendingApproval = isManagement && filterMode === "pending_management";
  const registerQuery = registerSearch.trim().toLowerCase();
  const matchesQuery = (...fields) => !registerQuery
    || fields.some((field) => String(field ?? "").toLowerCase().includes(registerQuery));
  const statuses = [...new Set([...QUOTE_STATUSES, ...quoteList.map(q => q.status), status].filter(Boolean))];
  const filtered = Boolean(registerQuery || status || from || to || record || ["review","revisions"].includes(filterMode));
  const displayedQuotes = selectQuotes(quoteList, { view: filterMode, user, status, from, to, record, order })
    .filter((quote) => !showingPendingApproval || (quote.status === "Sent" && requiresManagementApproval(quote)))
    .filter((quote) => matchesQuery(quote.quote_number, quote.pastel_reference, quote.id, clientName(quote.client_id)));
  // Newest first; a customer's reference, contact name or request text finds the lead.
  const displayedLeads = newestLeadsFirst(openLeads).filter((lead) => matchesQuery(clientName(lead.client_id), ...leadSearchFields(lead)));
  const resultCount = showingLeads ? displayedLeads.length : displayedQuotes.length;
  const pageCount = Math.max(1, Math.ceil(resultCount / QUOTATION_PAGE_SIZE));
  const page = Math.min(registerPage, pageCount);
  const offset = (page - 1) * QUOTATION_PAGE_SIZE;

  function showSavedQuote(id) {
    setExpanded(new Set([id]));
    setRegisterSearch("");
    setRegisterPage(1);
    setSearchParams({ record: id }, { replace: true });
  }

  function selectRegisterView(view) {
    setSearchParams(view === "all" ? {} : { view }, { replace: true });
    setRegisterSearch("");
    setRegisterPage(1);
  }

  const buttonClass = "inline-flex min-h-11 items-center justify-center rounded-md border px-3 py-2 text-sm font-semibold transition-colors disabled:opacity-50";

  // The preview uses the same words as the email that is sent.
  const previewHeading = emailPreviewQuote
    ? quotationEmailHeading(emailPreviewQuote, clients.find((c) => c.id === emailPreviewQuote.client_id))
    : null;

  return (
    <div className="space-y-3">
      <PageHeaderBanner
        eyebrow={userCanCreateQuote ? "Sales" : "Management"}
        title="Quotation management"
        subtitle={userCanCreateQuote
          ? "Open a quotation to edit, send or record a client purchase order."
          : "Review sent quotations and check supporting documents before approval."}
        iconPath={ICONS.document}
        aside={userCanCreateQuote
          ? <button type="button" onClick={() => openCreate()} className="inline-flex min-h-11 items-center justify-center rounded-md border border-orac-blue bg-orac-blue px-3 py-2 text-sm font-semibold text-white hover:brightness-105">New quotation</button>
          : null}
      />

      {error && <ErrorBanner message={error} />}
      {leadHandoffError && <ErrorBanner message={leadHandoffError} />}
      {userCanCreateQuote && leadLoadError && (
        <div className="space-y-2">
          <ErrorBanner message={leadLoadError} />
          <Button type="button" variant="secondary" onClick={load}>Retry loading leads</Button>
        </div>
      )}
      {analysisError && <ErrorBanner message={analysisError} />}
      {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <div className="space-y-2 rounded-lg border border-orac-border-default bg-orac-surface px-4 pb-2">
        <div role="group" aria-label="Quotation views" className="flex flex-wrap gap-x-5 border-b border-orac-border-default" data-testid={isManagement ? "management-quote-filter" : undefined}>
          {[
            ["all", "Quotation register"],
            ...(userCanCreateQuote ? [["leads", "Ready to quote"]] : []),
            ["review", "For my review"],
            ["revisions", "Revisions"],
            ...(isManagement ? [["pending_management", "Pending Management approval"]] : [])
          ].map(([view,label]) => (
            <button key={view} type="button" aria-pressed={filterMode === view} onClick={() => selectRegisterView(view)}
              className={"min-h-11 border-b-2 text-ux-label hover:text-orac-blue " + (filterMode === view ? "border-orac-blue font-bold text-orac-blue" : "border-transparent text-orac-text-secondary")}>{label}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 items-end gap-2 xl:grid-cols-5">
        <Field id="quotation-register-search" label={showingLeads ? "Search by client, contact, reference or work requested" : "Search by quotation number or client"} className="min-w-0 col-span-2">
          <Input
            id="quotation-register-search"
            type="search"
            value={registerSearch}
            onChange={(event) => {
              setRegisterSearch(event.target.value);
              setRegisterPage(1);
            }}
          />
        </Field>
        {!showingLeads && <>
          <Field id="quote-status-filter" label="Status">
            <Select id="quote-status-filter" className="min-h-11 w-full rounded-md border border-orac-border-default bg-orac-surface px-2 text-sm" value={status} onChange={e => changeCriteria("status", e.target.value)}>
              <option value="">All statuses</option>
              {statuses.map(value => <option key={value} value={value}>{quoteStatusLabel(value)}</option>)}
            </Select>
          </Field>
          <button type="button" className="min-h-11 font-medium text-orac-blue xl:hidden" aria-expanded={dateFiltersOpen}
            onClick={() => setDateFiltersOpen(open => !open)}>{dateFiltersOpen ? "Hide dates" : from || to ? "Dates applied" : "Filter dates"}</button>
          <Field id="quote-created-from" label="Created from" className={dateFiltersOpen ? "min-w-0" : "hidden min-w-0 xl:block"}><Input type="date" id="quote-created-from" value={from} onChange={e => changeCriteria("from",e.target.value)} /></Field>
          <Field id="quote-created-to" label="Created through" className={dateFiltersOpen ? "min-w-0" : "hidden min-w-0 xl:block"}><Input type="date" id="quote-created-to" value={to} onChange={e => changeCriteria("to",e.target.value)} /></Field>
        </>}
        </div>
        {invalidRange && <p role="alert" className="text-orac-danger-text">The end date must be on or after the start date.</p>}
        {!loading && !loadFailed && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ux-secondary">
          <span role="status" className="font-medium">
            {resultCount ? (offset + 1) + "–" + Math.min(offset + QUOTATION_PAGE_SIZE, resultCount) + " of " : ""}{resultCount} {showingLeads ? "leads" : "quotations"}
          </span>
          {!showingLeads && <>
            <div className="w-44"><Select aria-label="Sort quotations" value={order} onChange={e => changeCriteria("order",e.target.value)}>
              <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="number">Quotation number</option>
            </Select></div>
            {(filtered || showingPendingApproval || order !== "newest") && <Button type="button" variant="link" onClick={() => selectRegisterView("all")}>{record ? "Show all quotations" : "Clear filters"}</Button>}
            <div className="ml-auto [&>div]:mb-0"><DownloadListButton name="quotations" rows={displayedQuotes} columns={quotationColumns(clientName,linesFor)} /></div>
          </>}
          {pageCount > 1 && <nav aria-label={showingLeads ? "Lead pages" : "Quotation pages"} className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="sm" disabled={page === 1} onClick={() => setRegisterPage(page - 1)}>Previous</Button>
            <Button type="button" variant="ghost" size="sm" disabled={page === pageCount} onClick={() => setRegisterPage(page + 1)}>Next</Button>
          </nav>}
        </div>}
      </div>

      {showingLeads && !loading && !loadFailed && !leadLoadError && (
        <section aria-label="Ready to quote" className="rounded-lg border border-orac-border-default bg-orac-surface p-4 shadow-sm">
          <h2 className="text-base font-semibold text-orac-text-primary">Leads ready to quote</h2>
          {resultCount === 0 && <p className="mt-3 text-ux-secondary text-orac-text-secondary">{registerQuery ? "No leads match your search." : "No leads are ready to quote."}</p>}
          <ul className="mt-3 space-y-2">
            {displayedLeads.slice(offset, offset + QUOTATION_PAGE_SIZE).map((lead) => (
              <li key={lead.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-orac-border-default bg-orac-surface-muted px-3 py-2" data-lead-reference={leadReference(lead)}>
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium text-orac-slate">
                    <span className={`mr-2 inline-block rounded px-1.5 py-0.5 text-xs font-semibold ${lead.enquiry_type === "survey" ? "bg-indigo-100 text-indigo-800" : lead.urgency === "urgent" ? "bg-red-100 text-red-800" : "bg-sky-100 text-sky-800"}`} data-testid="lead-type">{leadTypeLabel(lead)}</span>
                    {lead.company_name || clientName(lead.client_id)}
                  </p>
                  <p className="text-sm text-orac-text-secondary">{lead.service_need}</p>
                  <p className="text-xs text-orac-text-secondary" data-testid="lead-meta">
                    Ref <span className="font-mono">{leadReference(lead)}</span>
                    {lead.contact_name ? ` · ${lead.contact_name}` : ""}
                    {lead.created_at ? ` · Received ${formatDateTime(lead.created_at)}` : ""}
                  </p>
                </div>
                <button type="button" onClick={() => openCreate(lead)} className={`${buttonClass} border-orac-blue text-orac-blue hover:bg-sky-50`}>Draft a quotation</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {loading ? (
        <PageLoadingSkeleton label={showingLeads ? "Loading leads" : "Loading quotations"} />
      ) : loadFailed ? <Button type="button" variant="secondary" onClick={load}>Retry loading quotations</Button> : showingLeads ? null : displayedQuotes.length === 0 ? (
        !error && (
          <div className="rounded-lg border border-orac-border-default bg-orac-surface shadow-sm">
            <PageEmptyState
              iconPath={ICONS.document}
              title={record ? "Quotation unavailable" : filtered ? "No matching quotations" : showingPendingApproval ? "No quotations awaiting Management approval" : "No quotations yet"}
              subtitle={filtered
                ? "Clear filters to see the quotations available to you."
                : showingPendingApproval
                  ? "Sent quotations over USD 5,000 or with a discount appear here."
                  : userCanCreateQuote
                    ? "Use New quotation or choose a lead in Ready to quote."
                    : "Quotations will appear here when they are available to review."}
            />
          </div>
        )
      ) : (
        <div className="rounded-xl border border-orac-border-default bg-orac-surface shadow-sm">
          <table aria-label="Quotation register" className="block w-full text-left text-sm lg:table lg:table-fixed">
            <thead className="hidden border-b border-orac-border-default text-orac-text-secondary lg:table-header-group">
              <tr>{["Quotation", "Client", "Lines", "Amount", "Status", "Actions"].map((label,i) =>
                <th key={label} scope="col" className={["w-[19%]", "w-[22%]", "w-[9%]", "w-[17%] text-right", "w-[18%]", "w-[15%] text-right"][i] + " px-3 py-3 font-medium"}>{label}</th>
              )}</tr>
            </thead>
            <tbody className="block divide-y divide-orac-border-default lg:table-row-group">
          {displayedQuotes.slice(offset, offset + QUOTATION_PAGE_SIZE).map((quote) => {
              const actions = userCanCreateQuote ? quoteActionsFor(quote) : {};
              const lines = linesFor(quote.id);
              const total = quoteAmount(quote, lines);
              const busy = busyId === quote.id;
              const showApprove = canApproveQuote(quote, user);
              const showDispatch = canDispatchQuote(quote, user);
              const opened = expanded.has(quote.id);
              const taxNote = draftTaxNote(quote, quoteTaxPreview, pendingQuoteStatus.current.has(quote.id));
              const ref = quote.quote_number || quote.id;
              const detailId = "quote-details-" + encodeURIComponent(quote.id);
              const actionLabel = showApprove ? "Review" : actions.canEdit ? "Open draft" :
                userCanCreateQuote && quote.status === "Approved_Pending_PO" && (!quote.currency || quote.currency === "USD") ? "PO details" : "View";
              return (
                <React.Fragment key={quote.id}>
                  <tr className={"grid grid-cols-2 items-center gap-y-1 py-2 [overflow-wrap:anywhere] lg:table-row " + (opened ? "bg-orac-surface-muted" : "hover:bg-orac-row-hover")}>
                    <td className="px-3 py-2">
                      <h2 className="font-bold text-orac-text-primary">{quote.quote_number || quote.id}</h2>
                      {quote.pastel_reference && <p data-evidence="quote-pastel-reference" className="text-ux-body font-medium text-orac-text-primary">Pastel {quote.pastel_reference}</p>}
                      <span className="text-ux-caption text-orac-text-secondary">{createdDay(quote) || "Date unavailable"}</span>
                    </td>
                    <td className="px-3 py-2">{clientName(quote.client_id)}</td>
                    <td className="px-3 py-2 tabular-nums">{lines.length ? <>{lines.length}<span className="lg:hidden">{lines.length === 1 ? " line" : " lines"}</span></> :
                      <span className="text-orac-warning-text">No lines</span>}</td>
                    <td className="px-3 py-2 text-right font-medium tabular-nums">{total == null ? "—" : (quote.currency || "USD") + " " + formatAmount(total)}</td>
                    <td className="px-3 py-2"><StatusBadge status={quote.status} /></td>
                    <td className="px-3 text-right">
                      <button type="button" aria-expanded={opened} aria-controls={detailId} aria-label={(opened ? "Close" : "Open") + " quotation " + ref}
                        onClick={() => toggleRecord(quote.id)} className="min-h-11 px-1 font-semibold text-orac-blue hover:underline">
                        {opened ? "Close" : actionLabel} <span aria-hidden="true">{opened ? "−" : "+"}</span>
                      </button>
                    </td>
                  </tr>
                  <tr hidden={!opened} id={detailId} className={opened ? "block lg:table-row" : "hidden"}>
                    <td colSpan={6} className="block p-4 lg:table-cell">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong>{ref} · {clientName(quote.client_id)}</strong>
                        <Button type="button" variant="secondary" onClick={() => documents.download("quotes", quote.id)}>Download PDF</Button>
                      </div>
                      {!lines.length && <p className="mt-2 text-orac-warning-text">No lines are visible. Check the original quotation before proceeding.</p>}
                  <details className="mt-3 text-ux-body">
                    <summary className="min-h-11 cursor-pointer py-2.5 font-medium text-orac-text-primary">Quotation details and evidence</summary>
                    <QuoteEvidenceSummary quote={quote} clientName={clientName} />
                    <QuoteLineSources lines={lines} />
                    {["Sales", "Admin"].includes(user.role) && quote.status !== "Cancelled" && <PastelReferenceForm quote={quote} onSaved={load} />}
                    {user.role === "Admin" && !(quote.status === "Draft" && quote.survey_id) && <QuotationEmailRecovery quote={quote} />}
                  </details>
                  {quote.status === "Draft" && quote.survey_id && (
                    <p className="mt-3 text-ux-body text-orac-warning-text">
                      This old survey estimate needs a replacement quotation using reviewed notes and approved rates.
                    </p>
                  )}

                  {["Sales", "Admin"].includes(user.role) && ["Sent", "Approved_Pending_PO"].includes(quote.status) && (!quote.currency || quote.currency === "USD") && <RecordClientPoForm quoteId={quote.id} onSaved={load} />}
                  {taxNote && actions.canSend && !quote.survey_id && (
                    <p className="mt-2 text-ux-body text-orac-warning-text">{taxNote}</p>
                  )}
                  {(actions.canEdit || actions.canSend || actions.canCancel || showApprove || showDispatch) && (
                    <div className="mt-4 flex flex-wrap gap-2 border-t border-orac-border-default pt-4">
                      {actions.canEdit && (
                        <button type="button" disabled={busy} onClick={() => openEdit(quote)} className={`${buttonClass} border-gray-300 text-orac-slate hover:bg-gray-50`}>Edit</button>
                      )}
                      {actions.canSend && !quote.survey_id && (
                        <button type="button" disabled={busy || !canSendQuote(quote, lines.length)} onClick={() => sendQuote(quote)} className={`${buttonClass} border-orac-blue bg-orac-blue text-white hover:brightness-105`}>{busy ? "Working..." : "Send to client"}</button>
                      )}
                      {actions.canCancel && (
                        <button type="button" disabled={busy} onClick={() => cancelQuote(quote)} className={`${buttonClass} border-red-200 text-red-700 hover:bg-red-50`}>{busy ? "Working..." : "Cancel"}</button>
                      )}
                      {showDispatch && (
                        <button type="button" disabled={busy} onClick={() => dispatchQuote(quote)} className={`${buttonClass} border-orac-blue bg-orac-blue text-white hover:brightness-105`}>{busy ? "Working..." : "Dispatch to field"}</button>
                      )}
                      {showApprove && (
                        <button type="button" disabled={busy} onClick={() => requestApproval(quote)} className={`${buttonClass} border-emerald-300 text-emerald-800 hover:bg-emerald-50`}>{busy ? "Working..." : "Approve"}</button>
                      )}
                      {v5Visible && quote.status !== "Cancelled" && (
                        <button type="button" disabled={busy} onClick={() => openEdit(quote, "revise")} className={`${buttonClass} border-orac-blue text-orac-blue hover:bg-sky-50`}>Revise quotation</button>
                      )}
                      {v5Visible && quote.revision_of_quote_id && (
                        <button type="button" disabled={busy} onClick={() => { setAcceptanceQuote(quote); setAcceptance({ evidence_reference: "", evidence_channel: "amended_po", accepted_on: "", notes: "" }); setAcceptanceError(""); }} className={`${buttonClass} border-amber-300 text-amber-900 hover:bg-amber-50`}>Record client acceptance</button>
                      )}
                      {analysisVisible && (
                        <button type="button" disabled={analysisBusyId === quote.id} onClick={() => analyzeQuote(quote)} className={`${buttonClass} border-gray-300 text-orac-slate hover:bg-gray-50`}>{analysisBusyId === quote.id ? "Analyzing..." : "Analyze evidence"}</button>
                      )}
                      {quote.status === "Sent" && !showApprove && (
                        <p className="self-center text-xs text-gray-500">
                          {quote.sent_by && quote.sent_by === user.id
                            ? "You sent this quote - a different Sales colleague, Management, or Admin fallback must approve it."
                            : "Quotations exceeding USD $5,000 or containing commercial discounts require Management approval."}
                        </p>
                      )}
                    </div>
                  )}
                    </td>
                  </tr>
                </React.Fragment>
              );
            })}
            </tbody>
          </table>
        </div>
      )}

      <Modal title={modalMode === "create" ? "New quotation" : modalMode === "revise" ? `Revise ${form.revising}` : "Edit draft quotation"} isOpen={Boolean(modalMode)} onClose={closeModal} size="xl">
        <form onSubmit={submitForm} className="space-y-4">
          <div ref={formErrorRef}>{formError && <ErrorBanner message={formError} />}</div>

          {modalMode === "revise" && (
            <Field id="quote-revision-reason" label="Why is it being revised?" required hint={`This saves a new version. ${form.revising} stays exactly as it is.`}>
              <Input id="quote-revision-reason" value={form.revision_reason || ""} maxLength={1000} onChange={(event) => setForm((current) => ({ ...current, revision_reason: event.target.value }))} />
            </Field>
          )}

          {form.request && (
            <section aria-label="What the client asked for" className="rounded-md border border-orac-border-default bg-orac-surface-muted p-3 text-ux-body text-orac-text-primary">
              <h3 className="font-semibold">What the client asked for</h3>
              <p>{[form.request.company_name, form.request.contact_name, form.request.email, form.request.phone].filter(Boolean).join(" · ")}</p>
              <p className="mt-1 whitespace-pre-wrap">{form.request.service_need}</p>
              <p className="mt-1 text-ux-secondary text-orac-text-secondary">Ref {leadReference(form.request)}</p>
            </section>
          )}

          <div>
            <label htmlFor="quote-client" className="mb-1 block text-sm font-semibold text-gray-700">Client</label>
            <select
              id="quote-client"
              value={form.client_id}
              disabled={modalMode !== "create" || Boolean(form.source_lead_id)}
              onChange={(event) => {
                const clientId = event.target.value;
                setForm((current) => ({
                  ...current, client_id: clientId, client_matched: false, equipment_tag_id: "",
                  // Another client can have other prices, so an approved price must be chosen again.
                  lines: current.lines.map((line) => line.rate_item_key
                    ? { ...line, rate_item_key: "", rate_source_line_id: "", item_source_type: "", item_source_id: "", item_code: "", unit_price: 0 }
                    : line)
                }));
              }}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm disabled:bg-gray-100"
            >
              <option value="">Select a client…</option>
              {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
            </select>
            {modalMode !== "create" && <p className="mt-1 text-xs text-gray-500">The client cannot be changed once a quotation is created.</p>}
            {form.source_lead_id && <p className="mt-1 text-ux-secondary text-orac-text-secondary">This quotation uses the client from the selected lead.</p>}
            {form.client_matched && <p className="mt-1 text-ux-secondary text-orac-text-secondary">Chosen because the company name is the same. Check that it is the right client.</p>}
            {form.unlinked_lead_id && !form.client_id && <p className="mt-1 text-ux-secondary text-orac-text-secondary">If {form.request?.company_name || "this company"} is not in the list, it is new or belongs to another salesperson. Ask Admin or Management to register it or give you access. The enquiry stays in Ready to quote until you save a draft.</p>}
          </div>

          {/* Commercial & Scope Settings */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="quote-scope" className="mb-1 block text-sm font-semibold text-gray-700">Scope summary</label>
              <textarea
                id="quote-scope"
                rows={2}
                placeholder="Scope of work overview..."
                value={form.scope_summary || ""}
                onChange={(e) => setForm((cur) => ({ ...cur, scope_summary: e.target.value }))}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="quote-assumptions" className="mb-1 block text-sm font-semibold text-gray-700">Assumptions & exclusions</label>
              <textarea
                id="quote-assumptions"
                rows={2}
                placeholder="Key assumptions, site escort, permits..."
                value={form.assumptions || ""}
                onChange={(e) => setForm((cur) => ({ ...cur, assumptions: e.target.value }))}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid gap-3 rounded-lg border border-gray-100 bg-gray-50/70 p-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-600">Currency</label>
              <div className="rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-orac-slate">USD ($)</div>
            </div>
            <div>
              <label htmlFor="quote-validity" className="mb-1 block text-xs font-medium text-gray-600">Validity (days)</label>
              <input
                id="quote-validity"
                type="number"
                min="1"
                value={form.validity_days || 30}
                onChange={(e) => setForm((cur) => ({ ...cur, validity_days: Number(e.target.value) || 30 }))}
                className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <label htmlFor="quote-discount" className="mb-1 block text-xs font-medium text-gray-600">Discount (%)</label>
              <input
                id="quote-discount"
                type="number"
                min="0"
                max="100"
                step="0.5"
                value={form.discount_percent || 0}
                onChange={(e) => setForm((cur) => ({ ...cur, discount_percent: Number(e.target.value) || 0 }))}
                className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <label htmlFor="quote-tax" className="mb-1 block text-xs font-medium text-gray-600">Tax treatment</label>
              <select
                id="quote-tax"
                value={quoteTaxPreview.status}
                onChange={(e) => setForm((cur) => ({ ...cur, tax_status: e.target.value }))}
                disabled={quoteTaxPreview.controlled}
                className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
              >
                {!quoteTaxPreview.controlled && <option value="provisional">Provisional development fixture (15%)</option>}
                <option value="taxable" disabled>Taxable (rate set by approved company configuration)</option>
                <option value="zero-rated">Zero-Rated (0%)</option>
                <option value="exempt">Exempt (0%)</option>
                <option value="unconfigured">Awaiting tax confirmation</option>
              </select>
            </div>
          </div>

          {quoteTaxPreview.approved ? (
            <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs text-sky-900">
              The preview uses the approved company tax setting. ORAC checks it again before issue.
            </div>
          ) : quoteTaxPreview.controlled ? (
            <div role="status" className="rounded-md border border-orac-warning-border px-3 py-2 text-ux-body text-orac-warning-text">
              {quoteTaxPreview.message} You can save a draft. Review the total after the tax setting is confirmed.
            </div>
          ) : (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
              <span className="font-semibold">Indicative preview only:</span> {PROVISIONAL_VAT_NOTICE} The server determines the controlled tax treatment before issue.
            </div>
          )}

          {form.mine_site_name && (
            <div className="text-ux-body"><strong>Request site</strong> {form.mine_site_name}</div>
          )}

          {/* Work Packages Management */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-gray-700">Work packages</span>
              <button type="button" onClick={addWorkPackage} className="text-xs font-semibold text-orac-blue hover:underline">+ Add work package</button>
            </div>
            <div className="flex flex-wrap gap-2">
              {(form.work_packages || []).map((wp) => (
                <div key={wp.id} className="flex items-center gap-1.5 rounded border border-gray-200 bg-white px-2 py-1 text-xs">
                  <span className="font-mono text-[10px] text-gray-400">{wp.id}:</span>
                  <input
                    type="text"
                    aria-label={`Work package name ${wp.id}`}
                    value={wp.title || wp.name || ""}
                    onChange={(e) => updateWorkPackage(wp.id, e.target.value)}
                    className="w-32 rounded border-0 p-0 text-xs font-medium text-gray-700 focus:ring-0"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Line items table */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-sm font-semibold text-gray-700">Structured line items</span>
              <button type="button" onClick={() => addLine()} className="text-xs font-semibold text-orac-blue hover:underline">+ Add line</button>
            </div>
            <p className="mb-2 text-ux-secondary text-orac-text-secondary">Choose an item to fill in its details. If it is not in the list, choose Other and type them. Check the quantity on every line.</p>
            {itemError && <p role="status" className="mb-2 text-ux-body">{itemError}</p>}
            <div className="space-y-2">
              {form.lines.map((line, index) => (
                <div key={index} className="grid gap-3 rounded-lg border border-gray-200 bg-white p-3 sm:grid-cols-6 sm:items-center">
                  <Field className="sm:col-span-6" id={"quote-item-" + index} label={`Item ${index + 1}`}>
                    <QuoteItemPicker
                      id={"quote-item-" + index}
                      line={line}
                      items={itemOptions}
                      loading={itemsLoading}
                      onSelect={(item) => changeLine(index, (current) => applyQuoteItem(current, item))}
                      onOther={() => changeLine(index, chooseOtherItem)}
                    />
                    {line.cost_type === "labour" && line.unit_of_measure === "each" && (
                    <p role="status" className="text-ux-secondary font-medium text-orac-warning-text">This labour line is priced per item. For hourly work, select hours under Unit of measure and check the quantity.</p>
                  )}
                  {line.requested_text && <p className="text-ux-secondary text-orac-text-secondary">Client asked for: {line.requested_text}</p>}
                    {unitDiffers(line) && <p role="status" className="text-ux-secondary font-medium text-orac-warning-text">The client asked in {line.requested_unit}, but this line is per {line.unit_of_measure}. Check the quantity.</p>}
                    {line.unit_to_check && <p role="status" className="text-ux-secondary font-medium text-orac-warning-text">Stores keeps this item in {line.unit_to_check}, which ORAC cannot price by. Choose the right unit below.</p>}
                  </Field>
                  <div className="sm:col-span-2">
                    <select
                      value={line.work_package_id || "wp_01"}
                      onChange={(e) => updateLine(index, "work_package_id", e.target.value)}
                      className="w-full rounded border border-gray-300 px-2 py-2 text-sm"
                      title="Work package"
                      aria-label={`Line ${index + 1} work package`}
                    >
                      {(form.work_packages || []).map((wp) => (
                        <option key={wp.id} value={wp.id}>{wp.title || wp.name || wp.id}</option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <select
                      value={line.cost_type || "material"}
                      onChange={(e) => updateLine(index, "cost_type", e.target.value)}
                      className="w-full rounded border border-gray-300 px-2 py-2 text-sm"
                      title="Cost type"
                      aria-label={`Line ${index + 1} cost type`}
                    >
                      {COST_TYPES.map((ct) => (
                        <option key={ct} value={ct}>{ct}</option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="text"
                      placeholder="Role / Resource"
                      value={line.resource_role || ""}
                      onChange={(e) => updateLine(index, "resource_role", e.target.value)}
                      className="w-full rounded border border-gray-300 px-2 py-2 text-sm"
                      title="Resource role or generic trade"
                      aria-label={`Line ${index + 1} resource role`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <input
                      type="text"
                      placeholder="Description"
                      aria-label={`Line ${index + 1} description`}
                      value={line.description}
                      onChange={(e) => updateLine(index, "description", e.target.value)}
                      className="w-full rounded border border-gray-300 px-2 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      placeholder="Qty"
                      aria-label={`Line ${index + 1} quantity`}
                      value={line.quantity}
                      onChange={(e) => updateLine(index, "quantity", e.target.value)}
                      className="w-full rounded border border-gray-300 px-2 py-2 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-1">
                    <select
                      disabled={Boolean(line.rate_item_key)}
                      value={line.unit_of_measure || "each"}
                      onChange={(e) => updateLine(index, "unit_of_measure", e.target.value)}
                      className="w-full rounded border border-gray-300 px-2 py-2 text-sm"
                      title="Unit of measure"
                      aria-label={`Line ${index + 1} unit of measure`}
                    >
                      {CANONICAL_UNITS_OF_MEASURE.map((uom) => (
                        <option key={uom} value={uom}>{uom}</option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-1">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Rate"
                      readOnly={Boolean(line.rate_item_key)}
                      value={line.unit_price}
                      onChange={(e) => updateLine(index, "unit_price", e.target.value)}
                      className="w-full rounded border border-gray-300 px-2 py-2 text-sm"
                      title="Unit price (USD)"
                      aria-label={`Line ${index + 1} unit price in USD`}
                    />
                  </div>
                  <div className="flex items-center justify-between sm:col-span-6 sm:justify-end sm:gap-3">
                    <span className="text-xs font-semibold text-gray-600">Line: {Number(line.unit_price) === 0 ? "no price yet" : formatUSD(lineTotal(line))}</span>
                    {form.lines.length > 1 && (
                      <button type="button" onClick={() => removeLine(index)} className="text-xs text-red-600 hover:underline">Remove</button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Commercial Breakdown Summary */}
            {(() => {
              const breakdown = calculateQuoteBreakdown(form.lines, form.discount_percent, quoteTaxPreview.status, quoteTaxPreview.rate);
              const requiresMgmt = breakdown.grandTotal > 5000 || Number(form.discount_percent) > 0;
              return (
                <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <div className="space-y-1 text-xs">
                    <div className="flex justify-between text-gray-600">
                      <span>Subtotal (excl. VAT):</span>
                      <span className="font-medium text-gray-800">{formatUSD(breakdown.preTax)}</span>
                    </div>
                    {Number(form.discount_percent) > 0 && (
                      <>
                        <div className="flex justify-between text-emerald-700">
                          <span>Discount ({form.discount_percent}%):</span>
                          <span className="font-medium">-{formatUSD(breakdown.discount)}</span>
                        </div>
                        <div className="flex justify-between text-gray-600">
                          <span>Net Subtotal:</span>
                          <span className="font-medium text-gray-800">{formatUSD(breakdown.netSubtotal)}</span>
                        </div>
                      </>
                    )}
                    {quoteTaxPreview.pending ? (
                      <div className="flex justify-between text-gray-600"><span>VAT</span><span>Pending</span></div>
                    ) : (
                    <div className="flex justify-between text-gray-600">
                      <span>
                        VAT {quoteTaxPreview.status === "provisional"
                          ? "(15% provisional development fixture)"
                          : quoteTaxPreview.status === "taxable"
                            ? "(approved company configuration)"
                            : quoteTaxPreview.status === "zero-rated" ? "(Zero-Rated)"
                              : quoteTaxPreview.status === "exempt" ? "(Exempt)" : "(Unconfigured)"}:
                      </span>
                      <span className="font-medium text-gray-800">{formatUSD(breakdown.tax)}</span>
                    </div>
                    )}
                    <div className="flex justify-between border-t border-gray-300 pt-1 text-sm font-bold text-orac-slate">
                      <span>{quoteTaxPreview.pending ? "Draft subtotal before VAT (USD)" : "Grand Total (USD)"}</span>
                      <span>{formatUSD(breakdown.grandTotal)}</span>
                    </div>
                  </div>
                  {requiresMgmt && (
                    <p className="mt-2 text-xs font-medium text-amber-800">
                      ⚠️ Approval note: This quotation will require Management/Director approval ({breakdown.grandTotal > 5000 && Number(form.discount_percent) > 0 ? "exceeds USD $5,000 and has commercial discount" : breakdown.grandTotal > 5000 ? "exceeds USD $5,000" : "has commercial discount"}).
                    </p>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="flex justify-end gap-2 border-t border-gray-100 pt-4">
            <button type="button" onClick={closeModal} className={`${buttonClass} border-gray-300 text-orac-slate hover:bg-gray-50`}>Cancel</button>
            <button type="submit" disabled={saving} className={`${buttonClass} border-orac-blue bg-orac-blue text-white hover:brightness-105`}>{saving ? "Saving..." : modalMode === "create" ? "Create draft" : modalMode === "revise" ? "Save as a new revision" : "Save changes"}</button>
          </div>
        </form>
      </Modal>

      <Modal title="Record Admin fallback approval" isOpen={Boolean(approvalExceptionQuote)} onClose={() => setApprovalExceptionQuote(null)}>
        <form onSubmit={submitApprovalException} className="space-y-4">
          <p className="text-sm text-orac-text-secondary">Use this exception only when Sales cannot complete the approval. Your reason is retained in the quotation audit trail.</p>
          {approvalExceptionError && <ErrorBanner message={approvalExceptionError} />}
          <div>
            <label htmlFor="approval-exception-reason" className="mb-1 block text-sm font-medium text-orac-text-primary">Fallback reason</label>
            <textarea id="approval-exception-reason" required minLength="10" rows="4" value={approvalExceptionReason} onChange={(event) => setApprovalExceptionReason(event.target.value)} className="w-full rounded-md border border-orac-border-strong bg-orac-surface px-3 py-2 text-sm text-orac-text-primary" placeholder="Why cannot Sales complete the approval?" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setApprovalExceptionQuote(null)} className={`${buttonClass} border-gray-300 text-orac-slate hover:bg-gray-50`}>Cancel</button>
            <button type="submit" className={`${buttonClass} border-emerald-300 bg-emerald-500 text-white hover:brightness-105`}>Approve with recorded fallback</button>
          </div>
        </form>
      </Modal>

      <RecordAnalysisModal title="Quote evidence analysis" analysis={analysis} onClose={() => setAnalysis(null)} />

      <Modal title="Record client acceptance" isOpen={Boolean(acceptanceQuote)} onClose={() => setAcceptanceQuote(null)}>
        <form onSubmit={recordAcceptance} className="space-y-4">
          {acceptanceError && <ErrorBanner message={acceptanceError} />}
          <p className="text-sm text-gray-600">Record the amended PO or written client acceptance received by Sales. This does not create an invoice.</p>
          <label className="block text-sm font-semibold text-gray-700">Evidence reference<input value={acceptance.evidence_reference} onChange={(event) => setAcceptance((value) => ({ ...value, evidence_reference: event.target.value }))} className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm" /></label>
          <label className="block text-sm font-semibold text-gray-700">Evidence type<select value={acceptance.evidence_channel} onChange={(event) => setAcceptance((value) => ({ ...value, evidence_channel: event.target.value }))} className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"><option value="amended_po">Amended PO</option><option value="written_acceptance">Written acceptance</option></select></label>
          <label className="block text-sm font-semibold text-gray-700">Acceptance date<input type="date" value={acceptance.accepted_on} onChange={(event) => setAcceptance((value) => ({ ...value, accepted_on: event.target.value }))} className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm" /></label>
          <label className="block text-sm font-semibold text-gray-700">Notes (optional)<textarea value={acceptance.notes} onChange={(event) => setAcceptance((value) => ({ ...value, notes: event.target.value }))} className="mt-1 min-h-20 w-full rounded-md border border-gray-300 px-3 py-2 text-sm" /></label>
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setAcceptanceQuote(null)} className={`${buttonClass} border-gray-300 text-orac-slate hover:bg-gray-50`}>Cancel</button><button type="submit" disabled={saving} className={`${buttonClass} border-orac-blue bg-orac-blue text-white hover:brightness-105`}>{saving ? "Saving..." : "Record acceptance"}</button></div>
        </form>
      </Modal>

      <EmailPreviewModal
        isOpen={Boolean(emailPreviewQuote)}
        onClose={() => setEmailPreviewQuote(null)}
        recipient={previewRecipient}
        recipientOptions={emailOptions}
        onRecipientChange={setSelectedRecipient}
        recipientMessage={recipientMessage}
        subject={previewHeading?.subject || ""}
        bodyText={emailPreviewQuote ? [
          previewHeading.greeting,
          "",
          `Please find attached Quotation ${emailPreviewQuote.quote_number || emailPreviewQuote.id} for your review.`,
          "",
          emailPreviewQuote.scope_summary ? `Scope: ${emailPreviewQuote.scope_summary}` : "",
          `Validity: ${emailPreviewQuote.validity_days || 30} days from issue date.`,
          "",
          "Should you have any queries or require further clarification, please do not hesitate to contact us.",
          "",
          "Kind regards,",
          "ORAC Systems (Pvt) Ltd",
          "Industrial Equipment Solutions"
        ].filter(Boolean).join("\n") : ""}
        referenceId={emailPreviewQuote?.quote_number || emailPreviewQuote?.id || ""}
        docType="Quotation"
        onDownloadDocument={() => documents.download("quotes", emailPreviewQuote.id)}
        onConfirmSend={confirmSendQuote}
        confirmLabel={pendingQuoteStatus.current.has(emailPreviewQuote?.id) ? "Retry saving quotation status" : "Send quotation email via ORAC"}
        directSend={true}
      />
    </div>
  );
}
