import { cardState } from "../lib/registerSearch.js";
import { officeApi } from "../features/office-directory/client.js";
import OfficeDirectoryPanel from "../features/office-directory/OfficeDirectoryPanel.jsx";
import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { collections, admin, totp } from "../api/client.js";
import { totpEnrollmentUiEnabled } from "../totpFlags.js";
import DataTable from "../components/DataTable.jsx";
import StatusBadge from "../components/StatusBadge.jsx";
import IconStatCard from "../components/IconStatCard.jsx";
import AdminAccessRequestsPage from "./AdminAccessRequestsPage.jsx";
import AdminAnalyticsPage from "./AdminAnalyticsPage.jsx";
import RetentionPreviewPanel from "../components/RetentionPreviewPanel.jsx";
import AdminAttendanceTab from "./AdminAttendanceTab.jsx";
import AdminEntitiesTab from "./AdminEntitiesTab.jsx";
import Modal from "../components/Modal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import TabNav from "../components/TabNav.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import { ICONS } from "../components/icons.jsx";
import { TECHNICIAN_TRADES } from "../constants/trades.js";
import { ZIM_BANKS } from "../constants/banks.js";
import Button from "../components/ui/Button.jsx";
import Badge from "../components/ui/Badge.jsx";
import Select from "../components/ui/Select.jsx";
import Input from "../components/ui/Input.jsx";
import ConfirmDialog from "../components/ui/ConfirmDialog.jsx";
import Field from "../components/ui/Field.jsx";
import ErrorSummary from "../components/ui/ErrorSummary.jsx";
import { CLIENT_FORM_FIELDS, fieldForServerMessage, validateClientFields, withoutProblems } from "../adminEntityFormModel.js";
import RecordOfWorkDossier from "../components/RecordOfWorkDossier.jsx";
import AdminUserFormModal from "../components/AdminUserFormModal.jsx";
import { StaffCardSettings, StaffCardVerifier } from "../components/StaffCardDialogs.jsx";
import PastelMappingSettings from "../components/PastelMappingSettings.jsx";
import ClientSalesAccessDialog, { SalesAccessCell } from "../components/ClientSalesAccessDialog.jsx";
import Notice from "../components/ui/Notice.jsx";
import {
  activeSalesPeople, peopleById, registerClientPayload, registeredClientMessage,
  salesAccessSearchText, salesPersonName, savedSalesAccessMessage
} from "../clientSalesAccessModel.js";
import { canManageClientSalesAccess } from "../serverReadRules.js";

function SearchField({ label, value, onChange, placeholder }) {
  return (
    <label className="relative block w-full max-w-sm">
      <span className="sr-only">{label}</span>
      <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-orac-text-muted" aria-hidden="true">
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" strokeLinecap="round" /></svg>
      </span>
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas pl-9 pr-3.5 py-2 text-ux-body text-orac-text-primary placeholder:text-orac-text-muted focus:border-orac-accent focus:outline-none focus:ring-2 focus:ring-orac-focus-ring/30"
      />
    </label>
  );
}

export default function AdminPage({ user }) {
  const navigate = useNavigate();
  const [users, setUsers] = useState([]);
  const [clients, setClients] = useState([]);
  const [profile, setProfile] = useState(null);

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const initialTab =
    user.role === "Admin" ? "users" :
    user.role === "Operations" ? "entities" :
    "clients";
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const focusedRequestId = searchParams.get("focus");
  const [activeTab, setActiveTab] = useState(
    ["access-requests", "offices"].includes(requestedTab) && user.role === "Admin" ? requestedTab : initialTab
  );
  // A second notification click while already on this page must still switch tabs.
  useEffect(() => {
    if (["access-requests", "offices"].includes(requestedTab) && user.role === "Admin") setActiveTab(requestedTab);
  }, [requestedTab, focusedRequestId, user.role]);

  const [saveBusy, setSaveBusy] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const [userModal, setUserModal] = useState({ open: false, data: null });
  const [clientModal, setClientModal] = useState({ open: false, data: null });
  const [userQuery, setUserQuery] = useState("");
  const [clientQuery, setClientQuery] = useState("");
  const [ticketModal, setTicketModal] = useState({ open: false, user: null, ticket: null, error: "", busy: false, verificationMethod: "in_person" });
  const [dossierModal, setDossierModal] = useState({ open: false, client: null, site: null });
  const [confirmAction, setConfirmAction] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState("");
  const [clientProblems, setClientProblems] = useState([]); // Batch 3.2: linked summary inside the client dialog
  const [clientServerError, setClientServerError] = useState("");
  useEffect(() => { if (clientModal.open) { setClientProblems([]); setClientServerError(""); } }, [clientModal.open]);
  const [showInactiveUsers, setShowInactiveUsers] = useState(false);
  const [showInactiveClients, setShowInactiveClients] = useState(false);
  const [staffIdBusyId, setStaffIdBusyId] = useState(null);
  const [cardSettingsUser, setCardSettingsUser] = useState(null);
  const [verifyCardOpen, setVerifyCardOpen] = useState(false);
  const [staffIdMessage, setStaffIdMessage] = useState({ id: null, text: "", isError: false });
  const [reissueTarget, setReissueTarget] = useState(null);
  const [reissueError, setReissueError] = useState("");
  // Client Directory > Sales access: which salesperson looks after each client.
  const [salesPeople, setSalesPeople] = useState([]);
  const [salesPeopleError, setSalesPeopleError] = useState("");
  const [salesAccessClient, setSalesAccessClient] = useState(null);
  const [salesAccessMessage, setSalesAccessMessage] = useState(null);
  const [newClientNotice, setNewClientNotice] = useState(null);

  const canManageUsers = user.role === "Admin";
  const canManageClients = user.role === "Admin" || user.role === "Management";
  const canManageSalesAccess = canManageClientSalesAccess(user.role);
  const canManageProfile = user.role === "Admin" || user.role === "Management";
  const canManageEntities = user.role === "Admin" || user.role === "Management" || user.role === "Operations";
  const canManageAttendance = user.role === "Admin" || user.role === "Operations";

  async function handleIssueStaffIdCard(targetUser) {
    setStaffIdBusyId(targetUser.id);
    setStaffIdMessage({ id: null, text: "", isError: false });
    try {
      const result = await admin.issueStaffIdCard(targetUser.id);
      setUsers((previous) => previous.map((row) => row.id === targetUser.id ? { ...row, staff_id_card_issued: true } : row));
      setStaffIdMessage({ id: targetUser.id, text: `Staff ID card issued (${result.worker_ref}).`, isError: false });
    } catch (err) {
      setStaffIdMessage({ id: targetUser.id, text: err.message, isError: true });
    } finally {
      setStaffIdBusyId(null);
    }
  }

  // Reissue cancels the printed card at once, so it is confirmed first.
  async function handleReissueStaffIdCard(targetUser) {
    setStaffIdBusyId(targetUser.id);
    setStaffIdMessage({ id: null, text: "", isError: false });
    try {
      await admin.reissueStaffIdCard(targetUser.id);
      setStaffIdMessage({
        id: targetUser.id,
        text: "Card reissued. Print the new card; the old card no longer works.",
        isError: false
      });
      setReissueTarget(null);
    } catch (err) {
      setReissueError(err.message);
    } finally {
      setStaffIdBusyId(null);
    }
  }

  async function load() {
    setLoading(true);
    setError("");
    setLoadFailed(false);
    try {
      const tasks = [];
      // FIX: previously clients were only fetched under canManageUsers,
      // even though the Client Directory tab is visible to canManageClients
      // (Admin or Management) - Management would see the tab but no data.
      if (canManageUsers) {
        tasks.push(collections.list("users").then(setUsers));
      }
      if (canManageClients) {
        tasks.push(collections.list("clients").then(setClients));
      }
      if (canManageSalesAccess) {
        // Kept apart from the rest of the load: if only this list fails, the clients still show.
        tasks.push(admin.listSalesPeople()
          .then((list) => { setSalesPeople(list || []); setSalesPeopleError(""); })
          .catch((err) => setSalesPeopleError(err.message)));
      }
      if (canManageProfile) {
        tasks.push(admin.getCompanyProfile().then(setProfile));
      }
      await Promise.all(tasks);
    } catch (err) {
      setError(err.message);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const [cardFilter, setCardFilter] = useState("");
  const cardCounts = useMemo(() => {
    const totals = { "Missing staff ID": 0, "Awaiting issue": 0, Issued: 0 };
    for (const person of users) {
      const state = cardState(person);
      if (state) totals[state]++;
    }
    return totals;
  }, [users]);
  const filteredUsers = useMemo(() => {
    let list = users;
    // Recycle bin toggle: show inactive users when toggled, active otherwise
    list = list.filter((entry) => showInactiveUsers ? !entry.is_active : entry.is_active !== false);
    if (cardFilter && !showInactiveUsers) list = list.filter(entry => cardState(entry) === cardFilter);
    const query = userQuery.trim().toLowerCase();
    if (!query) return list;
    return list.filter((entry) =>
      [entry.name, entry.email, entry.role, entry.worker_ref]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(query))
    );
  }, [users, userQuery, showInactiveUsers, cardFilter]);

  const hasTotpColumn = useMemo(
    () => filteredUsers.some((u) => typeof u.totp_enrolled === "boolean"),
    [filteredUsers]
  );
  const userColumns = useMemo(
    () => ["Name", "Email", "Role", ...(hasTotpColumn ? ["Authenticator"] : []), "Status", "Actions"],
    [hasTotpColumn]
  );

  const salesPeopleById = useMemo(() => peopleById(salesPeople), [salesPeople]);

  const filteredClients = useMemo(() => {
    let list = clients;
    // Recycle bin toggle: show inactive clients when toggled, active otherwise
    list = list.filter((entry) => showInactiveClients ? entry.is_active === false : entry.is_active !== false);
    const query = clientQuery.trim().toLowerCase();
    if (!query) return list;
    // The salesperson's name is searchable too, so "Sales 2" finds every client Sales 2 looks after.
    return list.filter((entry) =>
      [entry.name, entry.contact_person, entry.email, entry.client_type, canManageSalesAccess ? salesAccessSearchText(entry, salesPeopleById) : ""]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(query))
    );
  }, [clients, clientQuery, showInactiveClients, canManageSalesAccess, salesPeopleById]);

  const clientColumns = canManageSalesAccess
    ? ["Client Name", "Type", "Contact Person", "Email", "Salesperson", "Status", "Actions"]
    : ["Client Name", "Type", "Contact Person", "Email", "Status", "Actions"];

  async function saveProfile(e) {
    e.preventDefault();
    setError("");
    setSaveBusy(true);
    setSaveSuccess(false);
    try {
      const payload = { ...profile };
      if (payload.quotation_tax_configuration) {
        payload.quotation_tax_configuration = {
          ...payload.quotation_tax_configuration
        };
      }
      const updated = await admin.updateCompanyProfile(payload);
      setProfile(updated);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaveBusy(false);
    }
  }

  async function handleClientSave(e) {
    e.preventDefault();
    const form = new FormData(e.target);
    const payload = Object.fromEntries(form.entries());
    setClientServerError("");
    const found = validateClientFields(payload);
    setClientProblems(found);
    if (found.length) return;

    try {
      const isEdit = Boolean(clientModal.data?.id);
      let saved;
      if (isEdit) {
        saved = await admin.updateClient(clientModal.data.id, payload);
      } else {
        // The optional main salesperson goes in the same request; "Choose later" sends nothing for it.
        saved = await admin.createClient(registerClientPayload(payload));
      }
      setClientModal({ open: false, data: null });
      if (!isEdit && canManageSalesAccess && saved?.id) {
        // Chosen now: say who can see it. Left for later: no Sales user can see it yet, so offer the next step.
        const registered = registeredClientMessage(saved, salesPeopleById);
        setSalesAccessMessage(registered);
        setNewClientNotice(registered ? null : saved);
      }
      load();
    } catch (err) {
      // The dialog stays open with every typed value; the reason is shown in its summary.
      const field = fieldForServerMessage("clients", err.message);
      if (field) setClientProblems([{ field, message: err.message }]);
      else setClientServerError(`The client could not be saved. ${err.message}`);
    }
  }

  if (!canManageUsers && !canManageProfile && !canManageEntities && !canManageClients) {
    return <div className="p-8 text-center text-ux-body text-orac-text-muted">You do not have administrative access.</div>;
  }

  const tabs = [
    canManageUsers && { id: "users", label: "User management" },
    canManageUsers && { id: "offices", label: "Offices & appointments" },
    canManageClients && { id: "clients", label: "Client directory" },
    canManageUsers && { id: "access-requests", label: "Access requests" },
    (canManageUsers || canManageProfile) && { id: "analytics", label: "Analytics" },
    canManageUsers && { id: "retention", label: "Retention preview" },
    canManageEntities && { id: "entities", label: "Entity management" },
    canManageAttendance && { id: "attendance", label: "Attendance Badges & PINs" },
    canManageProfile && { id: "profile", label: "Company profile" },
  ].filter(Boolean);

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <div className="space-y-6">
        <PageHeaderBanner eyebrow="Administration" title="Administration Console" subtitle="Manage system users, client records, and company settings." iconPath={ICONS.users} />

        {canManageUsers && (
          <div className="grid gap-4 sm:grid-cols-3">
            {/* Counts and status come from the loaded data; never show 0 or "Online" before that is known. */}
            <IconStatCard label="Total Active Users" labelFirst value={loading ? "…" : users.filter(u => u.is_active).length} iconPath={ICONS.users} tone="blue" />
            <IconStatCard label="Registered Clients" labelFirst value={loading ? "…" : clients.length} iconPath={ICONS.building} tone="neutral" />
            <IconStatCard label="System Status" labelFirst value={loading ? "Checking…" : loadFailed ? "Not reachable" : "Online"} iconPath={ICONS.check} tone={loading ? "neutral" : loadFailed ? "red" : "green"} />
          </div>
        )}
      </div>

      {error && <ErrorBanner message={error} />}

      <TabNav tabs={tabs} activeId={activeTab} onChange={setActiveTab} label="Administration sections" />

      <div className="pt-2" role="tabpanel" id={`panel-${activeTab}`} aria-labelledby={`tab-${activeTab}`} tabIndex={-1}>

        {activeTab === "offices" && canManageUsers && <OfficeDirectoryPanel api={officeApi} />}
        {activeTab === "users" && canManageUsers && (
          <div className="space-y-4">
            {!showInactiveUsers && !loading && !loadFailed && <div role="group" aria-label="Staff ID status" className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">Staff cards</span>
              <Button type="button" variant={cardFilter ? "ghost" : "primary"} aria-pressed={!cardFilter} onClick={() => setCardFilter("")}>All active users</Button>
              {Object.entries(cardCounts).map(([state, count]) =>
                <Button key={state} type="button" variant={cardFilter === state ? "primary" : "ghost"}
                  aria-pressed={cardFilter === state} onClick={() => setCardFilter(state)}>{state} ({count})</Button>)}
            </div>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <SearchField label="Search users" value={userQuery} onChange={setUserQuery} placeholder="Name, email, role or Staff ID" />
                <div className="inline-flex rounded-lg border border-orac-border-default overflow-hidden shadow-2xs">
                  <Button
                    variant="secondary"
                    onClick={() => setShowInactiveUsers(false)}
                    className={`rounded-none border-0 shadow-none px-3 py-1.5 text-ux-caption font-semibold transition-colors ${!showInactiveUsers ? "bg-orac-accent text-white" : "bg-orac-surface text-orac-text-muted hover:bg-orac-row-hover"}`}
                  >
                    Active ({users.filter((u) => u.is_active !== false).length})
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => { setCardFilter(""); setShowInactiveUsers(true); }}
                    className={`rounded-none border-0 shadow-none px-3 py-1.5 text-ux-caption font-semibold transition-colors flex items-center gap-1.5 ${showInactiveUsers ? "bg-orac-warning-bg text-orac-warning-text border-l border-orac-warning-border" : "bg-orac-surface text-orac-text-muted hover:bg-orac-row-hover border-l border-orac-border-default"}`}
                  >
                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    Recycle Bin ({users.filter((u) => !u.is_active).length})
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => navigate("/finance#rate-books")} variant="secondary">
                  Saved Rate Books
                </Button>
                <Button onClick={() => setVerifyCardOpen(true)} variant="secondary">Verify Staff Card</Button>
                <Button onClick={() => setUserModal({ open: true, data: null })} variant="primary">
                  + Add new user
                </Button>
              </div>
            </div>
            {loading ? (
              <PageLoadingSkeleton label="Loading users" />
            ) : (
              <DataTable
                title="System Users"
                columns={userColumns}
                rows={filteredUsers}
                emptyText="No users found."
                renderRow={(u) => (
                  <tr key={u.id} className="transition-colors hover:bg-orac-row-hover group">
                    <td className="px-6 py-4">
                      <a
                        onClick={() => setUserModal({ open: true, data: u })}
                        className="cursor-pointer text-ux-body font-semibold text-orac-text-primary hover:underline hover:text-orac-accent"
                      >
                        {u.name || "—"}
                      </a>
                    </td>
                    <td className="px-6 py-4 text-ux-body text-orac-text-secondary">{u.email}</td>
                    <td className="px-6 py-4">
                      <Badge tone="neutral">{u.role}</Badge>
                    </td>
                    {hasTotpColumn && (
                      <td className="px-6 py-4">
                        {typeof u.totp_enrolled === "boolean" ? (
                          <Badge tone={u.totp_enrolled ? "success" : "neutral"}>
                            {u.totp_enrolled ? "Enrolled" : "Not set up"}
                          </Badge>
                        ) : null}
                      </td>
                    )}
                    <td className="px-6 py-4">
                      <StatusBadge status={u.is_active ? "Active" : "Inactive"} />
                    </td>
                    <td className="px-6 py-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2 flex-wrap justify-end">
                        <Button
                          variant="link"
                          onClick={() => setUserModal({ open: true, data: u })}
                          className="font-bold text-orac-accent"
                        >
                          Edit
                        </Button>
                        {canManageUsers && totpEnrollmentUiEnabled() && (
                          <Button
                            variant="secondary"
                            onClick={() => setTicketModal({ open: true, user: u, ticket: null, error: "", busy: false, verificationMethod: "in_person" })}
                            className="text-ux-caption font-semibold"
                          >
                            Issue ticket
                          </Button>
                        )}
                        {canManageUsers && u.staff_id_eligible && u.worker_ref && u.is_active !== false && (
                          <Button variant="secondary" className="text-ux-caption font-semibold" onClick={() => setCardSettingsUser(u)}>
                            Card details
                          </Button>
                        )}
                        {canManageUsers && u.staff_id_eligible && u.is_active !== false && (
                          u.staff_id_card_issued ? (
                            <>
                              <Button
                                variant="secondary"
                                onClick={() => navigate("/staff-id-card/" + encodeURIComponent(u.id))}
                                className="text-ux-caption font-semibold"
                              >
                                View card
                              </Button>
                              <Button
                                variant="secondary"
                                disabled={staffIdBusyId === u.id}
                                onClick={() => { setReissueError(""); setReissueTarget(u); }}
                                className="text-ux-caption font-semibold"
                              >
                                Reissue card
                              </Button>
                            </>
                          ) : u.worker_ref ? (
                            <Button
                              variant="secondary"
                              disabled={staffIdBusyId === u.id}
                              onClick={() => handleIssueStaffIdCard(u)}
                              className="text-ux-caption font-semibold"
                            >
                              Issue card
                            </Button>
                          ) : <span className="text-ux-caption text-orac-text-secondary">Staff ID pending</span>
                        )}
                        <Button
                          variant="link"
                          onClick={() => {
                            setConfirmAction({
                              type: "user",
                              entity: u,
                              isActive: u.is_active,
                              label: u.name || u.email,
                            });
                          }}
                          className={`font-bold ${u.is_active ? "text-orac-danger-text hover:text-red-700" : "text-orac-success-text hover:text-emerald-700"}`}
                        >
                          {u.is_active ? "Disable" : "Enable"}
                        </Button>
                      </div>
                      {staffIdMessage.id === u.id && staffIdMessage.text && (
                        <div className={`mt-1 text-ux-caption ${staffIdMessage.isError ? "text-orac-danger-text" : "text-orac-success-text"}`}>
                          {staffIdMessage.text}
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              />
            )}
          </div>
        )}

        {activeTab === "clients" && canManageClients && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-ux-caption text-orac-text-muted">
                  Top of the client-owned hierarchy: Client → Mine Site → Plant → Plant Section → Equipment Tag.
                  Manage mine sites, plants, plant sections and equipment tags under Entity Management.
                </p>
                <div className="inline-flex rounded-lg border border-orac-border-default overflow-hidden shadow-2xs">
                  <Button
                    variant="secondary"
                    onClick={() => setShowInactiveClients(false)}
                    className={`rounded-none border-0 shadow-none px-3 py-1.5 text-ux-caption font-semibold transition-colors ${!showInactiveClients ? "bg-orac-accent text-white" : "bg-orac-surface text-orac-text-muted hover:bg-orac-row-hover"}`}
                  >
                    Active ({clients.filter((c) => c.is_active !== false).length})
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => setShowInactiveClients(true)}
                    className={`rounded-none border-0 shadow-none px-3 py-1.5 text-ux-caption font-semibold transition-colors flex items-center gap-1.5 ${showInactiveClients ? "bg-orac-warning-bg text-orac-warning-text border-l border-orac-warning-border" : "bg-orac-surface text-orac-text-muted hover:bg-orac-row-hover border-l border-orac-border-default"}`}
                  >
                    <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    Recycle Bin ({clients.filter((c) => c.is_active === false).length})
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <SearchField label="Search clients" value={clientQuery} onChange={setClientQuery} placeholder="Search clients" />
                <Button onClick={() => setDossierModal({ open: true, client: null, site: null })} variant="secondary">
                  Record of Work
                </Button>
                <Button onClick={() => setClientModal({ open: true, data: null })} variant="primary">
                  + Register Client
                </Button>
              </div>
            </div>
            {canManageSalesAccess && (
              <p className="text-ux-caption text-orac-text-muted">
                Sales users only see the clients they look after. Use Sales access on a client to choose its main salesperson and sales team.
              </p>
            )}
            {canManageSalesAccess && salesPeopleError && (
              <ErrorBanner message={`The list of Sales users could not be loaded, so salesperson names may be missing. ${salesPeopleError}`} />
            )}
            {newClientNotice && (
              <Notice variant="warning" title={`${newClientNotice.name} is registered`}>
                <p>No Sales user can see this client until you choose its main salesperson.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button variant="primary" onClick={() => { setSalesAccessClient(newClientNotice); setNewClientNotice(null); }}>
                    Choose salesperson
                  </Button>
                  <Button variant="secondary" onClick={() => setNewClientNotice(null)}>Later</Button>
                </div>
              </Notice>
            )}
            {salesAccessMessage && (
              <Notice variant="success" title={salesAccessMessage.title}>
                <p>{salesAccessMessage.text}</p>
              </Notice>
            )}
            {loading ? (
              <PageLoadingSkeleton label="Loading clients" />
            ) : (
              <DataTable
                title="Client Directory"
                columns={clientColumns}
                rows={filteredClients}
                emptyText="No clients found."
                renderRow={(c) => {
                  // FIX: is_active must be read defensively (!== false, not a
                  // truthy check) — clients created before this field existed
                  // have no is_active at all, so a plain `c.is_active` read
                  // treated a fully active client as inactive: no Status
                  // column was shown at all, and this row's own Disable/
                  // Enable button read backwards ("Enable" on an active
                  // client) because of the same gap. See services/
                  // entityHierarchy.js on the backend for the matching fix.
                  const isActive = c.is_active !== false;
                  return (
                    <tr key={c.id} className="transition-colors hover:bg-orac-row-hover group">
                      <td className="px-6 py-4">
                        <a
                          onClick={() => setClientModal({ open: true, data: c })}
                          className="cursor-pointer text-ux-body font-semibold text-orac-text-primary hover:underline hover:text-orac-accent"
                        >
                          {c.name}
                        </a>
                      </td>
                      <td className="px-6 py-4">
                        <Badge tone="info">
                          {c.client_type === "walk_in" ? "Walk-In" : "Permanent"}
                        </Badge>
                      </td>
                      <td className="px-6 py-4 text-ux-body text-orac-text-secondary">{c.contact_person || "—"}</td>
                      <td className="px-6 py-4 text-ux-body text-orac-text-secondary">{c.email || "—"}</td>
                      {canManageSalesAccess && (
                        <td className="px-6 py-4"><SalesAccessCell client={c} people={salesPeople} /></td>
                      )}
                      <td className="px-6 py-4">
                        <StatusBadge status={isActive ? "Active" : "Inactive"} />
                      </td>
                      <td className="px-6 py-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {canManageSalesAccess && (
                            <Button
                              variant="link"
                              onClick={() => { setSalesAccessMessage(null); setSalesAccessClient(c); }}
                              aria-label={`Sales access for ${c.name}`}
                              className="font-bold text-orac-accent"
                            >
                              Sales access
                            </Button>
                          )}
                          <Button
                            variant="link"
                            onClick={() => setClientModal({ open: true, data: c })}
                            className="font-bold text-orac-accent"
                          >
                            Edit
                          </Button>
                          <Button
                            variant="link"
                            onClick={() => {
                              const isActive = c.is_active !== false;
                              setConfirmAction({
                                type: "client",
                                entity: c,
                                isActive,
                                label: c.name || c.email,
                              });
                            }}
                            className={`font-bold ${isActive ? "text-orac-danger-text hover:text-red-700" : "text-orac-success-text hover:text-emerald-700"}`}
                          >
                            {isActive?"Disable":"Enable"}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                }}
              />
            )}
          </div>
        )}

        {activeTab === "profile" && canManageProfile && profile && (
          <div className="max-w-2xl mx-auto">
            <form onSubmit={saveProfile} className="rounded-xl border border-orac-border-default bg-orac-surface p-8 shadow-sm">
              <div className="mb-6">
                <div className="flex items-center gap-2">
                  <h2 className="text-ux-section font-semibold text-orac-text-primary">Company Identity</h2>
                  <Badge tone="info">ORAC-owned internal configuration</Badge>
                </div>
                <p className="mt-1 text-ux-body text-orac-text-secondary">Update your trading name, legal entity, and contact details used on generated documents. This is ORAC's own record, not a client's — it is not part of the Client → Mine Site → Plant → Plant Section → Equipment Tag hierarchy.</p>
              </div>
              <div className="space-y-5">
                {[
                  { key: "company_name", label: "Trading Name", help: "The main brand name presented to clients." },
                  { key: "legal_name", label: "Legal Entity Name", help: "Used for invoices and formal documents." },
                  { key: "address", label: "Registered Address", help: "Physical headquarters." },
                  { key: "phone", label: "Contact Phone" },
                  { key: "email", label: "Contact Email", type: "email" },
                  { key: "tax_registration", label: "ORAC Tax Number (TIN or VAT)", help: "Printed as the Supplier Tax ID on client statements, receipts, credit notes and invoice previews.", maxLength: 64 },
                  { key: "payment_instructions", label: "Payment Instructions", help: "Bank, account name, account number, branch and the reference clients should quote. Printed on client statements and invoice previews.", multiline: true, maxLength: 1000 },
                ].map((field) => {
                  const Control = field.multiline ? "textarea" : "input";
                  return (
                    <div key={field.key}>
                      <label htmlFor={`company-${field.key}`} className="mb-1 block text-ux-label font-semibold text-orac-text-primary">{field.label}</label>
                      <Control
                        id={`company-${field.key}`}
                        aria-describedby={field.help ? `company-${field.key}-hint` : undefined}
                        {...(field.multiline ? { rows: 4 } : { type: field.type || "text" })}
                        value={profile[field.key] || ""}
                        maxLength={field.maxLength}
                        onChange={(e) => setProfile({ ...profile, [field.key]: e.target.value })}
                        className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2 text-ux-body text-orac-text-primary focus:border-orac-accent focus:outline-none focus:ring-2 focus:ring-orac-focus-ring/30 transition-all"
                      />
                      {field.help && <p id={`company-${field.key}-hint`} className="mt-1 text-ux-caption text-orac-text-muted">{field.help}</p>}
                    </div>
                  );
                })}
                <section className="space-y-4 rounded-xl border border-orac-warning-border bg-orac-warning-surface p-4" aria-labelledby="quotation-tax-heading">
                  <div>
                    <h3 id="quotation-tax-heading" className="text-ux-label font-semibold text-orac-text-primary">Controlled quotation tax</h3>
                    <p className="mt-1 text-ux-secondary text-orac-text-secondary">Only an approved configuration is used when production tax controls are enabled. Sales-entered tax values are ignored by the server. Record the accountant approval reference before marking this configuration approved.</p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="quotation-tax-status" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Tax treatment</label>
                      <select
                        id="quotation-tax-status"
                        value={profile.quotation_tax_configuration?.tax_status || ""}
                        onChange={(e) => setProfile({ ...profile, quotation_tax_configuration: { ...(profile.quotation_tax_configuration || {}), tax_status: e.target.value } })}
                        className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2 text-ux-body text-orac-text-primary focus:border-orac-accent focus:outline-none focus:ring-2 focus:ring-orac-focus-ring/30"
                      >
                        <option value="">Select tax treatment...</option>
                        <option value="taxable">Taxable</option>
                        <option value="zero-rated">Zero-rated</option>
                        <option value="exempt">Exempt</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="quotation-tax-rate" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Applied tax rate (%)</label>
                      <input
                        id="quotation-tax-rate"
                        type="number"
                        min="0"
                        max="100"
                        step="0.001"
                        value={profile.quotation_tax_configuration?.applied_tax_rate == null ? "" : Number(profile.quotation_tax_configuration.applied_tax_rate) * 100}
                        onChange={(e) => {
                          const rawRate = e.target.value;
                          setProfile({
                            ...profile,
                            quotation_tax_configuration: {
                              tax_status: profile.quotation_tax_configuration?.tax_status || "",
                              ...(profile.quotation_tax_configuration || {}),
                              applied_tax_rate: rawRate === "" ? null : Number(rawRate) / 100
                            }
                          });
                        }}
                        className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2 text-ux-body text-orac-text-primary focus:border-orac-accent focus:outline-none focus:ring-2 focus:ring-orac-focus-ring/30"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="quotation-tax-approval-reference" className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Accountant approval reference</label>
                    <input
                      id="quotation-tax-approval-reference"
                      value={profile.quotation_tax_configuration?.approval_reference || ""}
                      onChange={(e) => setProfile({
                        ...profile,
                        quotation_tax_configuration: {
                          tax_status: profile.quotation_tax_configuration?.tax_status || "",
                          ...(profile.quotation_tax_configuration || {}),
                          approval_reference: e.target.value
                        }
                      })}
                      className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2 text-ux-body text-orac-text-primary focus:border-orac-accent focus:outline-none focus:ring-2 focus:ring-orac-focus-ring/30"
                      placeholder="Accountant sign-off or policy reference"
                    />
                  </div>
                  <label className="flex items-start gap-3 text-ux-body text-orac-text-primary">
                    <input
                      type="checkbox"
                      checked={Boolean(profile.quotation_tax_configuration?.approved)}
                      onChange={(e) => setProfile({
                        ...profile,
                        quotation_tax_configuration: {
                          tax_status: profile.quotation_tax_configuration?.tax_status || "",
                          ...(profile.quotation_tax_configuration || {}),
                          approved: e.target.checked
                        }
                      })}
                      className="mt-0.5 h-4 w-4 rounded border-orac-border-strong text-orac-accent focus:ring-orac-accent"
                    />
                    <span>I confirm this is an accountant-approved production quotation tax configuration.</span>
                  </label>
                </section>
                <div className="pt-4 border-t border-orac-border-default mt-6">
                  <Button type="submit" variant="primary" disabled={saveBusy} className="w-full">
                    {saveBusy ? "Saving Changes..." : "Save Profile Settings"}
                  </Button>
                  {saveSuccess && (
                    <div className="mt-3 text-center text-ux-body font-medium text-orac-success-text bg-orac-success-bg border border-orac-success-border py-2 rounded-lg">
                      Company profile updated successfully.
                    </div>
                  )}
                </div>
              </div>
            </form>
          </div>
        )}

        {activeTab === "profile" && user.role === "Admin" && <PastelMappingSettings clients={clients} />}

        {activeTab === "access-requests" && canManageUsers && (
          <div className="pt-4 animate-in fade-in">
            <AdminAccessRequestsPage focusId={focusedRequestId} />
          </div>
        )}


        {activeTab === "retention" && canManageUsers && <RetentionPreviewPanel />}

        {activeTab === "analytics" && (canManageUsers || canManageProfile) && (
          <div className="pt-4 animate-in fade-in">
            <AdminAnalyticsPage />
          </div>
        )}

        {activeTab === "entities" && canManageEntities && (
          <div className="pt-4 animate-in fade-in">
            <AdminEntitiesTab user={user} />
          </div>
        )}

        {activeTab === "attendance" && canManageAttendance && (
          <div className="pt-4 animate-in fade-in">
            <AdminAttendanceTab user={user} />
          </div>
        )}
      </div>

      <AdminUserFormModal
        isOpen={userModal.open}
        data={userModal.data}
        clients={clients}
        onClose={() => setUserModal({ open: false, data: null })}
        onSaved={() => { setUserModal({ open: false, data: null }); load(); }}
      />

      <Modal title={clientModal.data ? "Edit Client" : "Register Client"} isOpen={clientModal.open} onClose={() => { setClientModal({ open: false, data: null }); setClientProblems([]); setClientServerError(""); }}>
        <form noValidate onSubmit={handleClientSave} className="space-y-4">
          <ErrorSummary problems={clientProblems} serverError={clientServerError}
            fieldIds={{ name: "client-name", contact_person: "client-contact_person", email: "client-email", primary_sales_owner_id: "client-primary_sales_owner_id" }} />
          <Field id="client-name" label="Client Name" required summary error={clientProblems.find((p) => p.field === "name")?.message}>
            <Input id="client-name" name="name" defaultValue={clientModal.data?.name || ""} onInput={() => setClientProblems((p) => withoutProblems(p, "name"))} />
          </Field>
          <Field id="client-type" label="Client Type">
            <select id="client-type" name="client_type" defaultValue={clientModal.data?.client_type || "permanent"} className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2 text-ux-body text-orac-text-primary focus:border-orac-accent focus:ring-2 focus:ring-orac-focus-ring/30">
              <option value="permanent">Permanent Account</option>
              <option value="walk_in">Walk-In / Once-off</option>
            </select>
          </Field>
          {CLIENT_FORM_FIELDS.filter((f) => f.name !== "name").map((f) => (
            <Field key={f.name} id={`client-${f.name}`} label={f.label} summary error={clientProblems.find((p) => p.field === f.name)?.message}>
              <Input id={`client-${f.name}`} name={f.name} type={f.type || "text"} defaultValue={clientModal.data?.[f.name] || ""} onInput={() => setClientProblems((p) => withoutProblems(p, f.name))} />
            </Field>
          ))}
          {/* New clients only: an existing client's salesperson is changed with Sales access, which asks for a reason. */}
          {!clientModal.data && canManageSalesAccess && (
            activeSalesPeople(salesPeople).length > 0 ? (
              <Field id="client-primary_sales_owner_id" label="Main salesperson" summary
                error={clientProblems.find((p) => p.field === "primary_sales_owner_id")?.message}
                hint="This person can see the client and its work straight away. If you choose later, no Sales user can see the client until you do. Add a sales team afterwards with Sales access.">
                <Select id="client-primary_sales_owner_id" name="primary_sales_owner_id" defaultValue=""
                  onChange={() => setClientProblems((p) => withoutProblems(p, "primary_sales_owner_id"))}>
                  <option value="">Choose later</option>
                  {activeSalesPeople(salesPeople).map((person) => (
                    <option key={person.id} value={person.id}>
                      {salesPersonName(person)}{person.name && person.email ? ` (${person.email})` : ""}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <div>
                <p className="mb-1 block text-ux-label font-semibold text-orac-text-primary">Main salesperson</p>
                <p className="text-ux-caption text-orac-text-muted">
                  {salesPeopleError
                    ? "The list of Sales users could not be loaded. Save the client, then choose its salesperson with Sales access."
                    : "There are no active Sales users yet. Save the client, then choose its salesperson with Sales access once one is added."}
                </p>
              </div>
            )
          )}
          <div className="pt-4 flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setClientModal({ open: false, data: null })}>Cancel</Button>
            <Button type="submit" variant="primary">Save Client</Button>
          </div>
        </form>
      </Modal>

      {canManageSalesAccess && (
        <ClientSalesAccessDialog
          isOpen={!!salesAccessClient}
          client={salesAccessClient}
          people={salesPeople}
          canAddUsers={canManageUsers}
          onClose={() => setSalesAccessClient(null)}
          onSaved={(updated) => {
            setSalesAccessMessage(savedSalesAccessMessage(updated || salesAccessClient, salesPeopleById));
            setSalesAccessClient(null);
            load();
          }}
        />
      )}

      {/* Issue Enrollment Ticket Modal (V5 Mock) */}
      {totpEnrollmentUiEnabled() && (
      <Modal
        title={ticketModal.ticket ? "Enrollment Ticket Issued" : "Issue Enrollment Ticket"}
        isOpen={ticketModal.open}
        onClose={() => setTicketModal({ open: false, user: null, ticket: null, error: "", busy: false, verificationMethod: "in_person" })}
      >
        {ticketModal.ticket ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-orac-success-border bg-orac-success-bg p-4 text-orac-success-text">
              <div className="font-semibold text-ux-body">Single-Use Ticket Active</div>
              <p className="mt-1 text-ux-secondary">
                Deliver this ticket to <strong className="text-orac-text-primary">{ticketModal.user?.name || ticketModal.user?.email}</strong>. It expires in 30 minutes.
              </p>
            </div>

            <div className="rounded-lg border border-orac-border bg-orac-surface-muted p-4 text-center">
              <div className="text-ux-caption font-semibold text-orac-text-muted mb-1">
                One-Time Ticket
              </div>
              <div className="text-xl font-mono font-bold text-orac-text-primary select-all">
                {ticketModal.ticket}
              </div>
            </div>

            <p className="text-ux-caption text-orac-text-muted">
              The user enters this ticket along with their password at <strong>/enroll</strong> to link their authenticator app.
            </p>

            <div className="flex justify-end gap-3 pt-2">
              <Button
                variant="secondary"
                onClick={() => {
                  navigator.clipboard?.writeText(ticketModal.ticket);
                }}
              >
                Copy ticket
              </Button>
              <Button
                variant="primary"
                onClick={() => setTicketModal({ open: false, user: null, ticket: null, error: "", busy: false, verificationMethod: "in_person" })}
              >
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setTicketModal((m) => ({ ...m, busy: true, error: "" }));
              try {
                const res = await totp.issueTicket(ticketModal.user.id);
                setTicketModal((m) => ({
                  ...m,
                  busy: false,
                  ticket: res?.ticket || res?.data?.ticket || ""
                }));
              } catch (err) {
                setTicketModal((m) => ({
                  ...m,
                  busy: false,
                  error: err.message || "Failed to issue ticket."
                }));
              }
            }}
            className="space-y-4"
          >
            <div className="rounded-lg border border-orac-info-border bg-orac-info-bg p-3.5 text-ux-secondary text-orac-info-text">
              You cannot issue a ticket for an account you created or whose password you set. Another Admin must do it.
            </div>

            <div>
              <p className="text-ux-body font-semibold text-orac-text-primary">
                Recipient: <strong className="text-orac-accent">{ticketModal.user?.name || ticketModal.user?.email}</strong> ({ticketModal.user?.role})
              </p>
            </div>

            <div className="space-y-1">
              <label htmlFor="verify-method" className="block text-ux-label font-semibold text-orac-text-primary">
                How did you check who this is?
              </label>
              <p className="text-ux-caption text-orac-text-muted">
                Checklist for your records - not stored by the system
              </p>
              <Select
                id="verify-method"
                value={ticketModal.verificationMethod}
                onChange={(e) => setTicketModal((m) => ({ ...m, verificationMethod: e.target.value }))}
              >
                <option value="in_person">In person at the office / on site</option>
                <option value="voice_call">Voice call to their verified phone number</option>
                <option value="video_call">Video call with government ID presented</option>
              </Select>
            </div>

            {ticketModal.error && (
              <div role="alert" className="rounded-lg border border-orac-danger-border bg-orac-danger-bg p-3 text-ux-secondary text-orac-danger-text">
                {ticketModal.error}
              </div>
            )}

            <div className="flex justify-end gap-3 pt-3 border-t border-orac-border">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setTicketModal({ open: false, user: null, ticket: null, error: "", busy: false, verificationMethod: "in_person" })}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={ticketModal.busy}
              >
                {ticketModal.busy ? "Issuing…" : "Issue ticket"}
              </Button>
            </div>
          </form>
        )}
      </Modal>
      )}

      {cardSettingsUser && <StaffCardSettings staff={cardSettingsUser} onClose={saved => {
        if (saved) setStaffIdMessage({ id: cardSettingsUser.id, text: "Card details saved. Issue or reissue the card to apply them.", isError: false });
        setCardSettingsUser(null);
      }} />}
      {verifyCardOpen && <StaffCardVerifier onClose={() => setVerifyCardOpen(false)} />}

      <RecordOfWorkDossier
        isOpen={dossierModal.open}
        user={user}
        onClose={() => setDossierModal({ open: false, client: null, site: null })}
        initialClient={dossierModal.client}
        initialSite={dossierModal.site}
      />

      <ConfirmDialog
        isOpen={!!reissueTarget}
        error={reissueError}
        busy={!!reissueTarget && staffIdBusyId === reissueTarget.id}
        onClose={() => { setReissueTarget(null); setReissueError(""); }}
        onConfirm={() => reissueTarget && handleReissueStaffIdCard(reissueTarget)}
        title="Reissue Staff ID card?"
        message={`Reissue the Staff ID card for "${reissueTarget?.name || ""}"?`}
        detail="The printed card stops working straight away, including for attendance. The Staff ID number stays the same. Print and hand over the new card."
        confirmText="Yes, reissue card"
      />

      <ConfirmDialog
        isOpen={!!confirmAction}
        error={confirmError}
        onClose={() => { setConfirmAction(null); setConfirmError(""); }}
        onConfirm={async () => {
          if (!confirmAction) return;
          setConfirmBusy(true);
          try {
            const collection = confirmAction.type === "user" ? "users" : "clients";
            if (confirmAction.isActive) {
              await admin.deactivateEntity(collection, confirmAction.entity.id);
            } else {
              await admin.reactivateEntity(collection, confirmAction.entity.id);
            }
            setConfirmAction(null);
            setConfirmError("");
            load();
          } catch (err) {
            setConfirmError(err.message); // shown inside the dialog; retry or cancel
          } finally {
            setConfirmBusy(false);
          }
        }}
        title={confirmAction?.isActive ? "Confirm Deactivation" : "Confirm Reactivation"}
        message={
          confirmAction?.isActive
            ? `Are you sure you want to deactivate "${confirmAction?.label}"?`
            : `Are you sure you want to reactivate "${confirmAction?.label}"?`
        }
        detail={
          confirmAction?.isActive
            ? `This ${confirmAction?.type} will be moved to the Recycle Bin and will no longer appear in active lists. You can restore them later from the Recycle Bin.`
            : `This ${confirmAction?.type} will be restored to active status and will appear in all active lists again.`
        }
        confirmText={confirmAction?.isActive ? "Yes, Deactivate" : "Yes, Reactivate"}
        tone={confirmAction?.isActive ? "danger" : "success"}
        busy={confirmBusy}
      />

    </div>
  );
}
