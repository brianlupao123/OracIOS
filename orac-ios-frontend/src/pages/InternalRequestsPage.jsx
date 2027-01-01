import Select from "../components/ui/Select.jsx";
import Field from "../components/ui/Field.jsx";
import { internalRequestsWorkspace } from "../accessPolicy.js";
import TransportRequestsPanel from "../components/TransportRequestsPanel.jsx";
import { surveysEnabled } from "../surveyFlags.js";
import { SurveyAssignmentList } from "../components/SurveyAppointment.jsx";
import { INTERNAL_REQUEST_INBOX_ROLES, INTERNAL_REQUEST_OUTBOX_ROLES, INTERNAL_REQUEST_SENDER_ROLES, SURVEY_ASSIGNEE_ROLES } from "../serverReadRules.js";
import React, { useCallback, useEffect, useState } from "react";
import { internalWorkRequests } from "../api/client.js";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import InternalRequestCard from "../components/InternalRequestCard.jsx";
import InternalRequestForm from "../components/InternalRequestForm.jsx";
import { ICONS } from "../components/icons.jsx";
import { ErrorBanner, PageEmptyState } from "../components/PageStates.jsx";
import {
  APPROVE_REGISTRATION_ACTION, COORDINATION_ONLY_NOTICE, INTERNAL_REQUEST_STATUSES, asRequestList, describeApproval,
  isForbidden, isStaleState, normaliseOptions
} from "../internalWorkRequestModel.js";

const EMPTY_LIST = { items: [], loading: true, loaded: false, error: "", forbidden: false };

// One page: the person's own requests and, where the server allows it, the team
// inbox. The server scopes both lists from the session and supplies the create
// options and each request's allowed_actions; this page renders them and
// reloads from the server after every successful change.
export default function InternalRequestsPage({ user }) {
  const workspace = internalRequestsWorkspace(user?.role);
  if (workspace && workspace !== "general") {
    return <div className="space-y-6">
      <PageHeaderBanner eyebrow="Staff coordination" title="Internal Requests" subtitle="Request transport or review requests assigned to you." iconPath={ICONS.clipboard} />
      <TransportRequestsPanel key={user.id} fleet={workspace === "fleet"} />
    </div>;
  }

  return <InternalRequestsWorkspace key={JSON.stringify([user?.id, user?.role, user?.client_id])} user={user} />;
}

function InternalRequestsWorkspace({ user }) {
  const [options, setOptions] = useState(null);
  const [optionsState, setOptionsState] = useState({ loading: true, error: "", forbidden: false });
  const [outbox, setOutbox] = useState(EMPTY_LIST);
  const [inbox, setInbox] = useState(EMPTY_LIST);
  const [tab, setTab] = useState("mine");
  const [queue,setQueue]=useState("all");
  const [filter, setFilter] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [notes, setNotes] = useState({});
  const [openId, setOpenId] = useState("");
  const [detail, setDetail] = useState(null);

  const role = user?.role;
  // A role the server is known to refuse is shown the refused state without asking. A refusal is still handled below.
  const mayAsk = useCallback((kind) => (kind === "options" ? INTERNAL_REQUEST_SENDER_ROLES
    : kind === "inbox" ? INTERNAL_REQUEST_INBOX_ROLES : INTERNAL_REQUEST_OUTBOX_ROLES).includes(role), [role]);

  const loadOptions = useCallback(async () => {
    if (!mayAsk("options")) { setOptionsState({ loading: false, error: "", forbidden: true }); return; }
    setOptionsState({ loading: true, error: "", forbidden: false });
    try {
      setOptions(normaliseOptions(await internalWorkRequests.options()));
      setOptionsState({ loading: false, error: "", forbidden: false });
    } catch (err) {
      setOptionsState({ loading: false, error: err.message, forbidden: isForbidden(err) });
    }
  }, [mayAsk]);

  const loadList = useCallback(async (kind, status) => {
    const setList = kind === "inbox" ? setInbox : setOutbox;
    if (!mayAsk(kind)) { setList({ items: [], loading: false, loaded: true, error: "", forbidden: true }); return; }
    // forbidden is kept while reloading so the Team Inbox tab does not flicker.
    setList((current) => ({ ...current, loading: true, error: "" }));
    try {
      const rows = kind === "inbox" ? await internalWorkRequests.inbox(status || undefined,queue) : await internalWorkRequests.outbox(status || undefined);
      setList({ items: asRequestList(rows, kind === "inbox" ? "the team inbox" : "your requests"), loading: false, loaded: true, error: "", forbidden: false });
    } catch (err) {
      setList({ items: [], loading: false, loaded: true, error: err.message, forbidden: isForbidden(err) });
    }
  }, [mayAsk,queue]);

  const refreshAll = useCallback(() => Promise.all([loadList("mine", filter), loadList("inbox", filter)]), [loadList, filter]);

  const loadDetail = useCallback(async (id) => {
    setDetail({ id, loading: true, error: "", data: null });
    try {
      setDetail({ id, loading: false, error: "", data: await internalWorkRequests.detail(id) });
    } catch (err) {
      setDetail({ id, loading: false, error: err.message, data: null });
    }
  }, []);

  useEffect(() => { loadOptions(); }, [loadOptions]);
  useEffect(() => { refreshAll(); }, [refreshAll]);

  // "Team Inbox" exists only when the server has answered the inbox request for
  // this session without refusing it. A refusal is not an error to show.
  const showInbox = inbox.loaded && !inbox.forbidden;
  const showMine = !outbox.forbidden;
  let activeTab = null;
  if (showMine) activeTab = tab === "inbox" && showInbox ? "inbox" : "mine";
  else if (!inbox.forbidden) activeTab = "inbox";
  const list = activeTab === "inbox" ? inbox : outbox;

  async function schedule(item,day) {
    setBusyId(item.id);
    setNotice("");
    setActionError("");
    try {
      await internalWorkRequests.followUp(item.id,day,item.schedule_revision);
      setNotice(day ? "Follow-up saved." : "Follow-up cleared.");
    } catch(err) { setActionError(err.message); }
    finally {
      setBusyId("");
      await refreshAll();
      if(openId===item.id) await loadDetail(item.id);
    }
  }

  async function create(payload) {
    await internalWorkRequests.create(payload);
    setNotice("");
    setActionError("");
    await refreshAll();
  }

  async function act(item, action) {
    setBusyId(item.id);
    setActionError("");
    setNotice("");
    try {
      const approving = action === APPROVE_REGISTRATION_ACTION;
      const updated = approving
        ? await internalWorkRequests.approveTechnician(item.id)
        : action === "acknowledge"
          ? await internalWorkRequests.acknowledge(item.id)
          : await internalWorkRequests.transition(item.id, action, notes[item.id]);
      setNotes((current) => ({ ...current, [item.id]: "" }));
      // An approval is the one action that adds a record (the technician), so it says so.
      setNotice(approving ? describeApproval(updated) : `"${item.subject}" is now ${updated?.status || "updated"}. Nothing else in ORAC was changed by this.`);
      await refreshAll();
      if (openId === item.id) await loadDetail(item.id);
    } catch (err) {
      if (err.sessionExpired) return;
      setActionError(err.message);
      if (isStaleState(err)) {
        await refreshAll();
        if (openId === item.id) await loadDetail(item.id);
      }
    } finally {
      setBusyId("");
    }
  }

  function toggle(id) {
    if (openId === id) {
      setOpenId("");
      setDetail(null);
      return;
    }
    setOpenId(id);
    loadDetail(id);
  }

  const tabClass = (active) => `min-h-11 rounded-md px-3.5 py-2 text-sm font-medium transition-colors ${active ? "bg-orac-navy text-white shadow-sm" : "text-gray-600 hover:bg-white hover:text-orac-navy"}`;

  return (
    <div className="space-y-6" data-evidence="internal-requests-page">
      <PageHeaderBanner eyebrow="Staff coordination" title="Internal Requests" subtitle="Coordinate with another team and respond to requests sent to you. Every step is recorded." iconPath={ICONS.clipboard} />
      <TransportRequestsPanel />
      <p data-evidence="coordination-notice" className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">{COORDINATION_ONLY_NOTICE}</p>

      {/* Personal bookings remain available to staff without a team inbox. */}
      {surveysEnabled() && SURVEY_ASSIGNEE_ROLES.includes(role) && !inbox.loading && <SurveyAssignmentList />}

      <div className="grid gap-6 lg:grid-cols-3">
        <section aria-label="Raise a request" className="lg:col-span-1">
          {optionsState.loading ? (
            <div className="py-12 text-center text-orac-text-muted">Loading request options...</div>
          ) : optionsState.forbidden ? (
            <div data-evidence="internal-requests-read-only" className="rounded-lg border border-slate-200 bg-white p-5 text-sm text-slate-700 shadow-sm">
              New internal requests are not available to your role.
              {showInbox && !inbox.error && " Use the Team Inbox to review requests sent to your team."}
            </div>
          ) : optionsState.error ? (
            <div className="space-y-3">
              <ErrorBanner message={optionsState.error} />
              <button type="button" onClick={loadOptions} className="min-h-11 rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-orac-slate hover:bg-gray-50">Try again</button>
            </div>
          ) : (
            <InternalRequestForm options={options} requesterRole={role} onCreate={create} />
          )}
        </section>

        <section aria-label="Requests" className="space-y-4 lg:col-span-2">
          {activeTab && <div className="flex flex-wrap items-center gap-3">
            <div role="group" aria-label="Request lists" className="flex items-center gap-1 rounded-lg bg-gray-100 p-1">
              {showMine && <button type="button" aria-pressed={activeTab === "mine"} onClick={() => setTab("mine")} className={tabClass(activeTab === "mine")}>My Requests</button>}
              {showInbox && <button type="button" aria-pressed={activeTab === "inbox"} onClick={() => setTab("inbox")} className={tabClass(activeTab === "inbox")}>Team Inbox</button>}
            </div>
            {activeTab==="inbox" && <Field id="inbox-work" label="Work">
              <Select id="inbox-work" value={queue} onChange={e=>setQueue(e.target.value)}>
                <option value="all">All team requests</option><option value="available">Unassigned</option>
                <option value="mine">My open work</option><option value="due">Due or overdue</option>
                <option value="later">Follow up later</option>
              </Select></Field>}
            <label htmlFor="iwr-filter" className="text-sm font-medium text-gray-600">Status</label>
            <select id="iwr-filter" value={filter} onChange={(event) => setFilter(event.target.value)} className="min-h-11 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
              <option value="">All statuses</option>
              {INTERNAL_REQUEST_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
            <button type="button" onClick={refreshAll} disabled={list.loading} className="min-h-11 rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-orac-slate hover:bg-gray-50 disabled:opacity-50">Refresh</button>
          </div>}

          {actionError && <ErrorBanner message={actionError} />}

          {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

          {!activeTab ? (
            <p data-evidence="forbidden-state" role="status" className="py-6 text-orac-text-muted">Your role has no access to internal request lists.</p>
          ) : list.loading ? (
            <div className="py-12 text-center text-orac-text-muted">{activeTab === "inbox" ? "Loading the team inbox..." : "Loading your requests..."}</div>
          ) : list.error ? (
            <div className="space-y-3">
              <div data-evidence={list.forbidden ? "forbidden-state" : undefined}><ErrorBanner message={list.error} /></div>
              {!list.forbidden && (
                <button type="button" onClick={refreshAll} className="min-h-11 rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-orac-slate hover:bg-gray-50">Try again</button>
              )}
            </div>
          ) : list.items.length === 0 ? (
            <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
              <PageEmptyState
                iconPath={ICONS.clipboard}
                title={activeTab === "inbox" && queue!=="all" ? "No matching requests" : activeTab === "inbox" ? "The team inbox is empty" : "No requests yet"}
                subtitle={filter ? `There are no ${filter.toLowerCase()} requests here.` : activeTab === "inbox" ? "Requests sent to your team will appear here." : "Requests you send will appear here with their status."}
              />
            </div>
          ) : (
            <ul className="space-y-4">
              {list.items.map((item) => (
                <InternalRequestCard
                  key={item.id}
                  item={item}
                  mode={activeTab}
                  open={openId === item.id}
                  detail={detail && detail.id === item.id ? detail : null}
                  note={notes[item.id] || ""}
                  noteLimit={options ? options.limits.note : undefined}
                  busy={busyId === item.id}
                  onToggle={toggle}
                  onNoteChange={(value) => setNotes((current) => ({ ...current, [item.id]: value }))}
                  onSchedule={schedule}
                  onAction={act}
                />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
