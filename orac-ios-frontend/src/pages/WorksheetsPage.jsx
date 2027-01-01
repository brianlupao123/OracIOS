import { commercialLabels, timesheetRange } from "../lib/timesheetPeriod.js";
import RegisterSearch from "../components/RegisterSearch.jsx";
import { searchRegister } from "../lib/registerSearch.js";
import Input from "../components/ui/Input.jsx";
import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { assistant, collections, worksheets, dispatch, documents } from "../api/client.js";
import { canAccessRoute, canEnterPaperTimesheet } from "../accessPolicy.js";
import { TIMESHEET_STATUS_FILTERS } from "../navModel.js";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import Select from "../components/ui/Select.jsx";
import Modal from "../components/Modal.jsx";
import SignaturePad from "../components/SignaturePad.jsx";
import WorksheetEvidence, { StatusPill } from "../components/WorksheetEvidence.jsx";
import KioskReviewPanel from "../components/KioskReviewPanel.jsx";
import AssignedMaterialsPanel from "../components/AssignedMaterialsPanel.jsx";
import PeriodPackPanel from "../components/PeriodPackPanel.jsx";
import RecordAnalysisModal from "../components/RecordAnalysisModal.jsx";
import { recordAnalysisVisible } from "../recordAnalysisFlags.js";
import { displayTrade } from "../constants/trades.js";
import { canEditWorksheet, canReviewWorksheet, canReviseWorksheet } from "../fieldStatusModel.js";
import TimesheetFormModal from "../components/TimesheetFormModal.jsx";
import TimesheetBulkImportModal from "../components/TimesheetBulkImportModal.jsx";
import { PaperEvidenceBadge, PaperEvidenceModal } from "../components/PaperEvidence.jsx";
import PaperEntryModal from "../components/PaperEntryModal.jsx";
import CrewSheetModal from "../components/CrewSheetModal.jsx";
import PaperDraftsPanel from "../components/PaperDraftsPanel.jsx";
import { paperDraftGroups } from "../lib/crewSheetLogic.js";
import EntrySourceBadge from "../components/EntrySourceBadge.jsx";
import TimesheetOutboxPanel from "../components/TimesheetOutboxPanel.jsx";
import { cacheDispatchOptions } from "../offlineTimesheetOutbox.js";
import { hoursSummary, signoffProgress, isTimesheetV2 } from "../lib/timesheetFormLogic.js";
import { canContinueOwnPaperEntry } from "../lib/paperEntryLogic.js";
import V5SignaturePanel from "../components/V5SignaturePanel.jsx";
import V5BillingReadinessPanel from "../components/V5BillingReadinessPanel.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import { v5ReadinessVisible, v5SheetEligibleForPanel, v5SignatureVisible } from "../v5SignatureModel.js";

const SUBMIT_ROLES = ["Admin", "Operations", "Technician", "Supervisor"];
const BULK_IMPORT_ROLES = ["Admin", "Operations", "Supervisor", "Sales"];
const KIOSK_REVIEW_ROLES = ["Admin", "Operations", "Supervisor"];
const MATERIAL_ROLES = ["Admin", "Operations", "Technician", "Supervisor"];
const PERIOD_PACK_ROLES = ["Admin", "Operations"];
const TIMESHEET_PAGE_SIZE = 8;
const SUBMISSION_QUEUE = { key: "to-submit", label: "To submit or correct" };
function localStore() { try { return window.localStorage; } catch { return null; } }

// Read-only verified-hours view for the commercial roles. Choose a dispatch, then load it.
function V5ReadinessByDispatch({ user, dispatches }) {
  const [id, setId] = useState("");
  const options = dispatches || [];
  return (
    <div className="space-y-2">
      <label htmlFor="v5-ready-dispatch" className="block text-sm font-semibold text-gray-600">Verified hours by dispatch (V5, read-only)</label>
      <select id="v5-ready-dispatch" value={id} onChange={(e) => setId(e.target.value)} className="min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-3 text-sm dark:bg-transparent">
        <option value="">Choose a dispatch</option>
        {options.map((d) => <option key={d.id} value={d.id}>{d.dispatch_number || d.id}</option>)}
      </select>
      {id && <V5BillingReadinessPanel key={id} user={user} dispatchId={id} label={options.find((d) => d.id === id)?.dispatch_number || id} />}
    </div>
  );
}

export default function WorksheetsPage({ user }) {
  const [items, setItems] = useState([]);
  const [dispatches, setDispatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [comment, setComment] = useState({});

  // Timesheet form (create or edit) and the offline outbox panel
  const [formOpen, setFormOpen] = useState(false);
  const [editingWs, setEditingWs] = useState(null);
  const [outboxKey, setOutboxKey] = useState(0);
  const [paperOpen, setPaperOpen] = useState(false);
  const [crewSheet, setCrewSheet] = useState(null); // { job } while the crew sheet is open
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [paperView, setPaperView] = useState(null); // the Timesheet whose signed paper copy is open
  const [searchParams, setSearchParams] = useSearchParams();
  // Status links from the sidebar use the same filter as the register.
  const technician = user.role === "Technician";
  const statusChoices = technician ? [...TIMESHEET_STATUS_FILTERS, SUBMISSION_QUEUE] : TIMESHEET_STATUS_FILTERS;
  const urlStatus = searchParams.get("status");
  const filter = statusChoices.some(({ key }) => key === urlStatus) ? urlStatus : "all";
  const setFilter = (key) => {
    setError("");
    const next = new URLSearchParams(searchParams);
    if (key === "all") next.delete("status"); else next.set("status", key);
    next.delete("page");
    setSearchParams(next, { replace: true });
  };
  const setTrade = (key) => {
    const next = new URLSearchParams(searchParams);
    if (key === "all") next.delete("trade"); else next.set("trade", key);
    next.delete("page");
    setSearchParams(next, { replace: true });
  };
  const setPage = (page) => {
    const next = new URLSearchParams(searchParams);
    if (page === 1) next.delete("page"); else next.set("page", String(page));
    setSearchParams(next, { replace: true });
  };
  const [notice, setNotice] = useState("");

  // Revision (a new linked draft after acknowledgement or approval)
  const [reviseTarget, setReviseTarget] = useState(null);
  const [reviseReason, setReviseReason] = useState("");
  const [reviseError, setReviseError] = useState("");

  const [analysis, setAnalysis] = useState(null);
  const [analyzingId, setAnalyzingId] = useState(null);

  async function handleAnalysis(id) {
    try {
      setAnalyzingId(id);
      const res = await assistant.recordAnalysis("field_worksheet", id);
      setAnalysis(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setAnalyzingId(null);
    }
  }

  const dispatchNumbers = new Map(dispatches.map(d => [d.id, d.dispatch_number]));
  function dispatchLabel(id) {
    return dispatchNumbers.get(id) || id;
  }

  const canSubmit = SUBMIT_ROLES.includes(user.role);
  const canPaperEntry = canEnterPaperTimesheet(user.role);

  // Deep link from the Daily Time Sheets page: /worksheets?paperEntry=1 opens the paper form once.
  useEffect(() => {
    if (searchParams.get("paperEntry") !== "1") return;
    if (canPaperEntry) setPaperOpen(true);
    const next = new URLSearchParams(searchParams); next.delete("paperEntry");
    setSearchParams(next, { replace: true });
  }, [searchParams, canPaperEntry]);

  // A link or a QR code on a Job Card: /worksheets?crewSheet=1&job=<Job Card number>. The sheet opens on that Job Card
  // only if this person's own list includes it, exactly as if they had typed the number.
  useEffect(() => {
    if (searchParams.get("crewSheet") !== "1" || loading) return;
    if (canPaperEntry) setCrewSheet({ job: searchParams.get("job") || "" });
    const next = new URLSearchParams(searchParams); next.delete("crewSheet"); next.delete("job");
    setSearchParams(next, { replace: true });
  }, [searchParams, canPaperEntry, loading]);

  function openCreate() { setEditingWs(null); setFormOpen(true); }
  function openEdit(ws) { setEditingWs(ws); setFormOpen(true); }
  function handleSaved(message, extra = {}) {
    setNotice(message);
    if (extra.queued) setOutboxKey((k) => k + 1);
    load();
  }

  async function load() {
    setLoading(true);
    setError("");
    setLoadError("");
    try {
      const [wsData, dcData] = await Promise.all([
        collections.list("field_worksheets"),
        collections.list("dispatch_cards").catch(() => [])
      ]);
      if (!Array.isArray(wsData)) throw new Error("Incomplete timesheet response. Retry loading timesheets.");
      setItems(wsData);
      if (dcData) { setDispatches(dcData); cacheDispatchOptions(localStore(), user.id, dcData); }
    } catch (err) {
      setLoadError(err.message || "Unable to load timesheets.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [signatureTarget, setSignatureTarget] = useState(null);

  async function handleSubmitTrigger(id) {
    setSignatureTarget(id);
    setShowSignatureModal(true);
  }

  async function submitOwnPaperDraft(id) {
    setError("");
    try {
      await worksheets.submit(id, {});
      setNotice("Paper Timesheet submitted for client acknowledgement.");
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function confirmSubmit(signatureDataUrl) {
    try {
      // The on-screen signature is a courtesy capture only: the server does not store it
      // as acknowledgement evidence. The client's acknowledgement is recorded when the
      // client representative signs in to the Client Portal.
      await worksheets.submit(signatureTarget, { signature: signatureDataUrl });
      await load();
      setShowSignatureModal(false);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRevise(e) {
    e.preventDefault();
    if (!reviseReason.trim()) { setReviseError("A reason is required."); return; }
    try {
      await worksheets.revise(reviseTarget.id, reviseReason.trim());
      setReviseTarget(null);
      setReviseReason("");
      setReviseError("");
      setNotice("A new Draft revision was created. The signed original is kept unchanged.");
      await load();
    } catch (err) {
      setReviseError(err.message);
    }
  }

  async function downloadPdf(id) {
    try { await documents.download("field_worksheets", id); }
    catch (err) { setError(err.message); }
  }

  async function handleReview(id, decision) {
    const note = comment[id] || "";
    if (decision === "return" && !note.trim()) {
      setError("A comment is required when returning a worksheet.");
      return;
    }
    try {
      await worksheets.review(id, decision, note);
      setComment({ ...comment, [id]: "" });
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  const tradeOptions = [...new Set(items.map((ws) => displayTrade(ws.technician_trade)))].sort();
  const urlTrade = searchParams.get("trade");
  const tradeFilter = tradeOptions.includes(urlTrade) ? urlTrade : "all";
  const [labels,setLabels]=useState(null);
  const [linkState,setLinkState]=useState("");
  const [extraTrades,setExtraTrades]=useState([]);
  const [findSheet, setFindSheet] = useState("");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  function changeSheetFilter(set, value) {
    set(value);
    if (searchParams.has("page")) setPage(1);
  }
  async function loadLabels() {
    setLinkState("loading");
    try {
      const [quotes,clients] = await Promise.all([collections.list("quotes"),collections.list("clients")]);
      if (!Array.isArray(clients) || !Array.isArray(quotes)) throw Error();
      setLabels(commercialLabels(dispatches,quotes,clients));
      setLinkState("ready");
    } catch {
      setLinkState("failed");
    }
  }
  function period(kind) {
    const date=fromDay || new Intl.DateTimeFormat("sv-SE",{timeZone:"Africa/Harare"}).format(new Date());
    const range=timesheetRange(date,kind);
    if(range){changeSheetFilter(setFromDay,range[0]);setToDay(range[1]);}
  }
  const timesheetColumns = [
    {title: "Timesheet", value: ws => ws.id},
    {title: "Job Card", value: ws => dispatchLabel(ws.dispatch_card_id)},
    ...(labels ? [
      {title:"Quotation",value:ws=>labels.get(ws.dispatch_card_id)?.quote || ""},
      {title:"Client",value:ws=>labels.get(ws.dispatch_card_id)?.client || ""}
    ]:[]),
    {title: "Work date", value: ws => ws.work_date},
    {title: "Worker", value: ws => ws.worker_name || ws.technician_name},
    {title: "Trade", value: ws => displayTrade(ws.technician_trade)},
    {title: "Hours recorded", value: hoursSummary},
    {title: "Status", value: ws => TIMESHEET_STATUS_FILTERS.find(option => option.key === ws.status)?.label || ws.status},
    {title: "Replaced", value: ws => ws.superseded_by ? "Yes" : "No"}
  ];
  const tradeItems = searchRegister(items.filter(ws => {
    if (tradeFilter !== "all" && ![tradeFilter,...extraTrades].includes(displayTrade(ws.technician_trade))) return false;
    if (!fromDay && !toDay) return true;
    const date = String(ws.work_date || "").slice(0,10);
    return Boolean(date && (!fromDay || date >= fromDay) && (!toDay || date <= toDay));
  }), timesheetColumns, findSheet);
  const submissionQueue = technician
    ? tradeItems.filter((ws) => ws.technician_id === user.id && !ws.superseded_by && canEditWorksheet(user.role, ws))
    : [];
  const counts = new Map([["all", tradeItems.length], [SUBMISSION_QUEUE.key, submissionQueue.length]]);
  for (const ws of tradeItems) counts.set(ws.status, (counts.get(ws.status) || 0) + 1);
  const filtered = filter === SUBMISSION_QUEUE.key
    ? submissionQueue
    : filter === "all" ? tradeItems : tradeItems.filter((ws) => ws.status === filter);
  const pageCount = Math.max(1, Math.ceil(filtered.length / TIMESHEET_PAGE_SIZE));
  const requestedPage = Number(searchParams.get("page"));
  const pageNumber = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, pageCount) : 1;
  const offset = (pageNumber - 1) * TIMESHEET_PAGE_SIZE;
  const pageItems = filtered.slice(offset, offset + TIMESHEET_PAGE_SIZE);
  const showCounts = !loading && !loadError;
  const statusLabel = ({ key, label }) => showCounts ? `${label} (${counts.get(key) || 0})` : label;
  const workShortcut = technician
    ? SUBMISSION_QUEUE
    : user.role === "Supervisor" ? statusChoices.find(({ key }) => key === "Client_Acknowledged") : null;
  const showKiosk = KIOSK_REVIEW_ROLES.includes(user.role);
  const showCrewEntry = ["Admin", "Operations"].includes(user.role);
  const showHistory = ["Admin", "Management", "Operations", "Supervisor"].includes(user.role);
  const showMaterials = MATERIAL_ROLES.includes(user.role);
  const showReadiness = v5ReadinessVisible(user.role);
  const showPeriodPacks = PERIOD_PACK_ROLES.includes(user.role);

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-orac-text-primary sm:text-3xl mb-2">Timesheets</h1>
          <p className="text-sm text-orac-text-secondary max-w-3xl leading-relaxed">
            Record hours and work completed on a Job Card. The client acknowledges submitted time before Supervisor review.
            This is separate from an <strong>Internal Request</strong>.
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-2 self-start sm:flex-row sm:self-auto">
          {BULK_IMPORT_ROLES.includes(user.role) && (
            <button
              type="button"
              onClick={() => setBulkImportOpen(true)}
              className="min-h-11 rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 shadow-sm transition-all hover:bg-gray-50 dark:border-gray-700 dark:bg-transparent dark:text-slate-200"
            >
              Bulk Import (CSV / Excel)
            </button>
          )}
          {canPaperEntry && <Button className="!px-4" onClick={() => setCrewSheet({ job: "" })}>Signed crew sheet</Button>}
          {canPaperEntry && (
            <button
              type="button"
              onClick={() => setPaperOpen(true)}
              className="min-h-11 rounded-lg bg-orac-blue px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:brightness-105"
            >
              Add Timesheet (Paper Entry)
            </button>
          )}
          {canSubmit && (
            <button
              onClick={openCreate}
              className={`min-h-11 rounded-lg px-4 py-2.5 text-sm font-semibold shadow-sm transition-all hover:brightness-105 ${canPaperEntry ? "border border-gray-300 bg-white text-gray-700 dark:bg-transparent dark:text-slate-200" : "bg-orac-blue text-white"}`}
            >
              + New Timesheet
            </button>
          )}
        </div>
      </div>

      <TimesheetOutboxPanel user={user} refreshKey={outboxKey} onSynced={load} />
      {canPaperEntry && (
        <PaperDraftsPanel jobLabel={dispatchLabel} onSent={handleSaved}
          groups={paperDraftGroups(items, (ws) => ws.status === "Draft" && ws.source === "paper_entry" && ws.created_by === user.id && ws.paper_entry && !ws.superseded_by)} />
      )}

      <div className="space-y-3 rounded-xl border border-orac-border-default bg-orac-surface p-3">
        {workShortcut && (
          <div role="group" aria-label="Timesheet shortcuts" className="flex flex-wrap gap-2">
            <Button size="sm" className="!min-h-11 !px-3" variant={filter === workShortcut.key ? "primary" : "secondary"} aria-pressed={filter === workShortcut.key} onClick={() => setFilter(workShortcut.key)}>
              {statusLabel(workShortcut)}
            </Button>
            <Button size="sm" className="!min-h-11 !px-3" variant={filter === "all" ? "primary" : "secondary"} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              {statusLabel(TIMESHEET_STATUS_FILTERS[0])}
            </Button>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field id="timesheet-status" label="Status">
            <Select id="timesheet-status" value={filter} onChange={(event) => setFilter(event.target.value)}>
              {statusChoices.map((choice) => <option key={choice.key} value={choice.key}>{statusLabel(choice)}</option>)}
            </Select>
          </Field>
          {tradeOptions.length > 1 && (
            <Field id="timesheet-trade" label="Trade">
              <Select id="timesheet-trade" aria-label="Filter timesheets by trade" value={tradeFilter} onChange={(event) => { setExtraTrades([]); setTrade(event.target.value); }}>
                <option value="all">All trades</option>
                {tradeOptions.map((trade) => <option key={trade} value={trade}>{trade}</option>)}
              </Select>
            </Field>
          )}
          <Field id="sheet-from" label="Worked from"><Input type="date" id="sheet-from" value={fromDay} onChange={e => changeSheetFilter(setFromDay,e.target.value)} /></Field>
          <Field id="sheet-to" label="Worked through"><Input type="date" id="sheet-to" value={toDay} onChange={e => changeSheetFilter(setToDay,e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <Button variant="secondary" size="sm" onClick={()=>period("week")}>Week of start date</Button>
          <Button variant="secondary" size="sm" onClick={()=>period("month")}>Month of start date</Button>
          {(fromDay || toDay) && <Button variant="secondary" size="sm" onClick={()=>{changeSheetFilter(setFromDay,"");setToDay("");}}>Clear dates</Button>}
          {["Sales","Admin","Management","Operations"].includes(user.role) && !labels &&
            <Button size="sm" variant="secondary" disabled={linkState==="loading"} onClick={loadLabels}>Include client and quotation</Button>}
          {linkState==="failed" && <p role="alert">Client and quotation details unavailable. Retry before using those search terms.</p>}
          {labels && <p role="status">Search and download include accessible client and quotation details. Blank references need review.</p>}
        </div>
        {tradeFilter!=="all" && tradeOptions.length>1 && <details>
          <summary>Include other trades ({extraTrades.length})</summary>
          <div className="flex flex-wrap gap-2">
            {tradeOptions.filter(t=>t!==tradeFilter).map(t=><Button key={t} size="sm" aria-pressed={extraTrades.includes(t)}
              variant={extraTrades.includes(t)?"primary":"secondary"}
              onClick={()=>changeSheetFilter(setExtraTrades,extraTrades.includes(t)?extraTrades.filter(v=>v!==t):[...extraTrades,t])}>{t}</Button>)}
          </div></details>}
        {fromDay && toDay && fromDay > toDay && <p role="alert">Choose an end date on or after the start date.</p>}
        {showCounts && <RegisterSearch name="timesheets" columns={timesheetColumns} rows={filtered} total={items.length}
          query={findSheet} onChange={value => changeSheetFilter(setFindSheet,value)} />}
        <p className="text-ux-caption text-orac-text-secondary">Search by worker, trade, Job Card or timesheet. The list includes all matching pages and marks replaced records. Use the approved Worksheet for pay.</p>
      </div>

      {showCounts && pageCount > 1 && (
        <nav aria-label="Timesheet pages" className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-ux-secondary text-orac-text-secondary">
            {offset + 1}–{Math.min(offset + TIMESHEET_PAGE_SIZE, filtered.length)} of {filtered.length} timesheets
          </p>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={pageNumber === 1} onClick={() => setPage(pageNumber - 1)}>Previous</Button>
            <Button size="sm" disabled={pageNumber === pageCount} onClick={() => setPage(pageNumber + 1)}>Next</Button>
          </div>
        </nav>
      )}

      {showKiosk || showCrewEntry || showHistory || showMaterials || showReadiness || showPeriodPacks ? (
        <details className="rounded-xl border border-orac-border-default bg-orac-surface">
          <summary className="min-h-11 cursor-pointer rounded-xl px-4 py-2.5 text-ux-label text-orac-text-primary">Timesheet tools</summary>
          <div className="space-y-4 px-3 pb-3">
            {showKiosk && <KioskReviewPanel user={user} />}
            {showCrewEntry && <Link to="/kiosk" className="block text-ux-label text-orac-accent underline">Kiosk Mode: Crew Time Entry</Link>}
            {showHistory && (
              <div className="flex flex-wrap gap-3 text-ux-label">
                <Link to="/legacy-history" className="text-orac-accent underline">Earlier timesheet records</Link>
                <Link to="/monthly-worksheets" className="text-orac-accent underline">Monthly worksheets</Link>
              </div>
            )}
            {showMaterials && <AssignedMaterialsPanel dispatches={dispatches} />}
            {v5ReadinessVisible(user.role) && <V5ReadinessByDispatch user={user} dispatches={dispatches} />}
            {showPeriodPacks && <PeriodPackPanel worksheets={items} />}
          </div>
        </details>
      ) : null}


      {error && (
        <div role="alert" className="rounded-xl border border-red-100 bg-red-50/80 px-4 py-3 text-sm text-red-600 shadow-sm backdrop-blur-sm">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 shadow-sm">
          {notice}
        </div>
      )}

      {loading ? (
        <PageLoadingSkeleton label="Loading timesheets" />
      ) : loadError ? (
        <div className="space-y-3">
          <ErrorBanner message={loadError} />
          <Button onClick={load}>Retry loading timesheets</Button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-orac-border-default bg-orac-surface px-4 py-16 flex flex-col items-center justify-center shadow-sm">
          <div className="h-12 w-12 rounded-full bg-orac-surface-muted flex items-center justify-center text-orac-text-muted mb-4">
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
          </div>
          <p className="text-sm font-medium text-orac-text-muted">{filter === SUBMISSION_QUEUE.key ? "No timesheets to submit or correct." : "No timesheets found."}</p>
          <p className="mt-1 text-xs text-orac-text-muted">{canSubmit ? "Change the filters or create a timesheet for a Job Card." : "Change the filters to see other timesheets."}</p>
          {canSubmit && (
            <button
              onClick={openCreate}
              className="mt-4 min-h-11 rounded-lg bg-orac-blue px-4 py-2 text-sm font-semibold text-white shadow-sm hover:brightness-105 transition-all"
            >
              + Create Timesheet
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {pageItems.map((ws) => (
            <div key={ws.id} className="group rounded-xl border border-orac-border-default bg-orac-surface p-5 shadow-sm transition-all hover:shadow-md hover:border-orac-accent">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-3 mb-2">
                    <span className="font-semibold text-orac-text-primary text-lg">{ws.activity || "Timesheet"}</span>
                    <StatusPill status={ws.status} />
                    <EntrySourceBadge worksheet={ws} />
                  </div>
                  <div data-evidence="timesheet-record-context" className="flex flex-wrap items-center gap-3 text-xs text-orac-text-muted mb-2">
                    <span>Timesheet {ws.id}</span>
                    {ws.work_date && <span>Worked {ws.work_date}</span>}
                    {ws.superseded_by && <span>Replaced</span>}
                    {canAccessRoute(user.role, "/job-cards") ? (
                      <Link to={`/job-cards/${encodeURIComponent(ws.dispatch_card_id)}`} className="text-orac-blue hover:underline">
                        Dispatch {dispatchLabel(ws.dispatch_card_id)}
                      </Link>
                    ) : (
                      <span>Dispatch {dispatchLabel(ws.dispatch_card_id)}</span>
                    )}
                    <PaperEvidenceBadge worksheet={ws} onOpen={setPaperView} />
                    {Array.isArray(ws.attendance_evidence_ids) && ws.attendance_evidence_ids.length > 0 && (
                      <span className="rounded border border-orac-info-border bg-orac-info-bg px-2 py-0.5 text-orac-info-text">
                        Attendance linked ({ws.attendance_evidence_ids.length})
                      </span>
                    )}
                  </div>
                  
                  <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-gray-500 mb-3">
                    <div className="flex items-center gap-1.5">
                      <svg className="w-4 h-4 text-orac-border-strong" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                      {hoursSummary(ws)}
                    </div>
                    {(ws.worker_name || ws.technician_name) && (
                      <div className="flex items-center gap-1.5">
                        <svg className="w-4 h-4 text-orac-border-strong" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                        {ws.worker_name || ws.technician_name}{ws.worker_type === "contractor" ? " (contractor)" : ""}
                      </div>
                    )}
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-gray-500">Trade</span>
                      {displayTrade(ws.technician_trade)}
                    </div>
                  </div>
                  
                  {ws.outcomes && (
                    <div className="mt-3 bg-gray-50/80 rounded-lg p-3 border border-gray-100">
                      <p className="text-sm font-semibold text-gray-500 mb-1">Activity Outcomes</p>
                      <p className="text-sm text-gray-700">{ws.outcomes}</p>
                    </div>
                  )}
                  {isTimesheetV2(ws) && (
                    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600" aria-label="Sign-off progress">
                      {signoffProgress(ws).map((p) => (
                        <span key={p.party} className={p.done ? "font-semibold text-emerald-700" : "text-gray-500"}>{p.done ? "Signed" : "Waiting"}: {p.party}</span>
                      ))}
                      {ws.synced_at && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-800">Captured offline</span>}
                    </div>
                  )}
                  {isTimesheetV2(ws) && (ws.server_checks?.flags || []).filter((f) => f.severity !== "info").map((f) => (
                    <p key={f.code + (f.date || "")} className={`mt-2 rounded-md px-2 py-1 text-xs ${f.severity === "blocking" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`}>{f.message}</p>
                  ))}
                  {ws.materials_used?.length > 0 && isTimesheetV2(ws) && (
                    <p className="mt-2 text-xs text-gray-600">Materials: {ws.materials_used.map((m) => `${m.quantity}${m.unit ? ` ${m.unit}` : ""} ${m.description}`).join("; ")}</p>
                  )}
                  <WorksheetEvidence worksheet={ws} role={user.role} />
                  {v5SignatureVisible(user.role) && v5SheetEligibleForPanel(ws) && <V5SignaturePanel ws={ws} user={user} />}
                </div>
                
                <div className="flex shrink-0 flex-col gap-2">
                  {canSubmit && (ws.status === "Draft" || ws.status === "Returned_For_Correction") && (
                    <button
                      onClick={() => handleSubmitTrigger(ws.id)}
                      className="min-h-[44px] rounded-lg bg-gray-900 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:bg-gray-800 focus:ring-2 focus:ring-gray-900/20"
                    >
                      Submit for Client Acknowledgement
                    </button>
                  )}
                  {canContinueOwnPaperEntry(user, ws) && (
                    <Button variant="primary" onClick={() => submitOwnPaperDraft(ws.id)}>Submit paper for client acknowledgement</Button>
                  )}
                  {(canEditWorksheet(user.role, ws) || canContinueOwnPaperEntry(user, ws)) && (
                    <button type="button" onClick={() => openEdit(ws)} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-5 py-2 text-sm font-semibold text-gray-700 dark:bg-transparent dark:text-slate-200">Edit</button>
                  )}
                  {canReviseWorksheet(user.role, ws) && (
                    <button type="button" onClick={() => { setReviseTarget(ws); setReviseReason(""); setReviseError(""); }} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-5 py-2 text-sm font-semibold text-gray-700 dark:bg-transparent dark:text-slate-200">Revise (new draft)</button>
                  )}
                  <button type="button" onClick={() => downloadPdf(ws.id)} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-5 py-2 text-sm font-semibold text-gray-700 dark:bg-transparent dark:text-slate-200">Download PDF</button>
                  {recordAnalysisVisible() && (
                    <button
                      type="button"
                      onClick={() => handleAnalysis(ws.id)}
                      disabled={analyzingId === ws.id}
                      className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-5 py-2 text-sm font-semibold text-gray-700 dark:bg-transparent dark:text-slate-200"
                    >
                      {analyzingId === ws.id ? "Analyzing..." : "Timesheet evidence analysis"}
                    </button>
                  )}
                </div>
              </div>

              {canReviewWorksheet(user.role, ws) && (
                <div className="mt-5 border-t border-gray-100 pt-5 bg-gray-50/30 -mx-5 -mb-5 px-5 pb-5 rounded-b-xl">
                  <label htmlFor={`review-${ws.id}`} className="block text-sm font-semibold text-gray-600 mb-2">Supervisor Review (the client has acknowledged this work)</label>
                  <textarea
                    id={`review-${ws.id}`}
                    placeholder="Enter review comments (required if returning)"
                    value={comment[ws.id] || ""}
                    onChange={(e) => setComment({ ...comment, [ws.id]: e.target.value })}
                    className="w-full rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm placeholder:text-orac-border-strong focus:border-orac-blue focus:outline-none focus:ring-4 focus:ring-orac-blue/10 transition-all shadow-sm"
                    rows={2}
                  />
                  <div className="mt-3 flex flex-wrap gap-3">
                    <button
                      onClick={() => handleReview(ws.id, "approve")}
                      className="min-h-[44px] rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition-all hover:bg-emerald-700"
                    >
                      Approve Timesheet
                    </button>
                    <button
                      onClick={() => handleReview(ws.id, "return")}
                      className="min-h-[44px] rounded-lg bg-white border border-gray-300 px-5 py-2 text-sm font-semibold text-gray-700 shadow-sm transition-all hover:bg-gray-50 hover:text-red-600 hover:border-red-200"
                    >
                      Return for Corrections
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Revise Modal */}
      <Modal
        title="Revise acknowledged or approved Timesheet"
        isOpen={Boolean(reviseTarget)}
        onClose={() => { setReviseTarget(null); setReviseError(""); }}
      >
        <form onSubmit={handleRevise} className="space-y-3">
          <p className="text-sm text-gray-600">Signed or approved records are never edited in place. This creates a new linked Draft that must be submitted, acknowledged and approved again.</p>
          {reviseError && <div role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-700 border border-red-200">{reviseError}</div>}
          <label htmlFor="ws-revise-reason" className="block text-sm font-semibold text-gray-600">Reason for the revision</label>
          <textarea id="ws-revise-reason" rows={3} required value={reviseReason} onChange={(e) => setReviseReason(e.target.value)} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <div className="flex justify-end gap-3">
            <button type="button" onClick={() => setReviseTarget(null)} className="min-h-[44px] px-4 text-sm font-medium text-gray-600">Cancel</button>
            <button type="submit" className="min-h-[44px] rounded-lg bg-orac-blue px-5 text-sm font-semibold text-white">Create revision</button>
          </div>
        </form>
      </Modal>

      {/* Audit view of the photo of the signed physical sheet */}
      <PaperEvidenceModal worksheet={paperView} onClose={() => setPaperView(null)} />

      {/* The one Timesheet form (create or edit) */}
      <TimesheetFormModal isOpen={formOpen} onClose={() => { setFormOpen(false); setEditingWs(null); }} user={user} dispatches={dispatches} editing={editingWs} onSaved={handleSaved} />
      {canPaperEntry && (
        <PaperEntryModal isOpen={paperOpen} onClose={() => setPaperOpen(false)} user={user} dispatches={dispatches} worksheets={items} onSaved={handleSaved} />
      )}
      {canPaperEntry && (
        <CrewSheetModal isOpen={Boolean(crewSheet)} startJob={crewSheet?.job} onClose={() => setCrewSheet(null)} user={user} dispatches={dispatches} onSaved={load} />
      )}
      {BULK_IMPORT_ROLES.includes(user.role) && (
        <TimesheetBulkImportModal
          isOpen={bulkImportOpen}
          onClose={() => setBulkImportOpen(false)}
          user={user}
          dispatches={dispatches}
          onImportComplete={(msg) => {
            setNotice(msg);
            load();
          }}
        />
      )}
      {showSignatureModal && (
        <Modal title="Client Representative Sign-Off" isOpen={showSignatureModal} onClose={() => setShowSignatureModal(false)}>
          <div className="p-4">
            <p className="text-sm text-orac-slate mb-2">This on-screen signature is a courtesy capture on this device. It is not stored as the client's acknowledgement.</p>
            <p className="text-sm text-orac-slate mb-4">The client representative's acknowledgement is recorded separately, under their own sign-in, in the Client Portal.</p>
            <SignaturePad
               onSave={confirmSubmit}
               onCancel={() => setShowSignatureModal(false)}
            />
          </div>
        </Modal>
      )}
      {analysis && (
        <RecordAnalysisModal
          title="Timesheet evidence analysis"
          analysis={analysis}
          onClose={() => setAnalysis(null)}
        />
      )}
    </div>
  );
}
