import { useRegisterTab } from "../lib/useRegisterTab.js";
import CorrectiveActionsPanel from "../components/CorrectiveActionsPanel.jsx";
import React, { useEffect, useState } from "react";
import { hse, documents } from "../api/client.js";
import RegisterTable from "../components/RegisterTable.jsx";
import Modal from "../components/Modal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import TabNav from "../components/TabNav.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import Button from "../components/ui/Button.jsx";
import Badge from "../components/ui/Badge.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";

const emptyAttendee = () => ({ technician_id: "", name: "", signature_present: false });

const INCIDENT_SEVERITIES = {
  NEAR_MISS: { label: "Near miss", variant: "warning" },
  FIRST_AID: { label: "First aid", variant: "info" },
  LOST_TIME_INJURY: { label: "Lost-time injury", variant: "danger" },
  FATALITY: { label: "Fatality", variant: "danger" }
};

const TABS = [
  { id: "overview", label: "Overview & Safety Metrics" },
  { id: "ppe", label: "Pre-Dispatch PPE Gate (S-11)" },
  { id: "toolbox", label: "Daily Toolbox Talks" },
  { id: "incidents", label: "Incidents & Near-Misses" },
  { id: "actions", label: "Corrective actions" }
];

export default function HseCompliancePage({ user }) {
  const [activeTab, setActiveTab] = useRegisterTab(TABS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const [summary, setSummary] = useState(null);
  const [ppeList, setPpeList] = useState([]);
  const [talks, setTalks] = useState([]);
  const [incidents, setIncidents] = useState([]);

  // Modals
  const [ppeModalOpen, setPpeModalOpen] = useState(false);
  const [toolboxModalOpen, setToolboxModalOpen] = useState(false);
  const [incidentModalOpen, setIncidentModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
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

  // Forms
  const [ppeForm, setPpeForm] = useState({
    dispatch_card_id: "",
    technician_id: user?.id || "",
    technician_name: user?.name || "",
    site_location: "",
    hard_hat_pass: false,
    metatarsal_boots_pass: false,
    heavy_chemical_gloves_pass: false,
    safety_glasses_pass: false,
    high_vis_vest_pass: false,
    respirator_mask_pass: false,
    ear_protection_pass: false,
    fall_arrest_harness_pass: false
  });

  const [toolboxForm, setToolboxForm] = useState({
    talk_date: new Date().toISOString().slice(0, 10),
    topic: "",
    site_location: "",
    attendees: [emptyAttendee()],
    hazards_identified: "",
    control_measures: ""
  });

  const [incidentForm, setIncidentForm] = useState({
    incident_date: new Date().toISOString().slice(0, 10),
    site_location: "",
    severity: "NEAR_MISS",
    description: "",
    immediate_action_taken: "",
    root_cause: "",
    corrective_preventative_action: ""
  });

  const [missingLists, setMissingLists] = useState([]);
  async function loadAll() {
    setLoading(true);
    setError("");
    try {
      const [sumRes, ppeRes, talksRes, incRes] = await Promise.all([
        hse.getSummary().catch(() => null),
        hse.listPpeChecklists().catch(() => null),
        hse.listToolboxTalks().catch(() => null),
        hse.listIncidents().catch(() => { setError("Incidents could not be loaded. Refresh before assigning an action."); return null; })
      ]);
      const lists = { ppe: ppeRes, toolbox: talksRes, incidents: incRes };
      setMissingLists(Object.keys(lists).filter(key => !Array.isArray(lists[key])));
      setSummary(sumRes);
      setPpeList(Array.isArray(ppeRes) ? ppeRes : []);
      setTalks(Array.isArray(talksRes) ? talksRes : []);
      setIncidents(Array.isArray(incRes) ? incRes : []);
    } catch (err) {
      setError(err.message || "Failed to load HSE compliance data");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleRecordPpe(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setSuccessMsg("");
    try {
      await hse.recordPreDispatchPpe(ppeForm);
      setSuccessMsg("Pre-dispatch PPE inspection verified and recorded against dispatch card.");
      setPpeModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateToolbox(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setSuccessMsg("");
    try {
      const attendees = toolboxForm.attendees.map(attendee => ({
        technician_id: attendee.technician_id.trim(),
        name: attendee.name.trim(),
        signature_present: attendee.signature_present
      }));
      if (attendees.some(attendee => !attendee.technician_id || !attendee.name)) {
        throw new Error("Enter a technician ID and name for each attendee.");
      }
      if (new Set(attendees.map(attendee => attendee.technician_id)).size !== attendees.length) {
        throw new Error("Record each technician only once for this talk.");
      }

      await hse.createToolboxTalk({
        talk_date: toolboxForm.talk_date,
        topic: toolboxForm.topic,
        site_location: toolboxForm.site_location,
        attendees,
        hazards_identified: toolboxForm.hazards_identified,
        control_measures: toolboxForm.control_measures
      });
      setSuccessMsg("Daily Toolbox Talk recorded in safety compliance audit vault.");
      setToolboxModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  function updateToolboxAttendee(index, change) {
    setToolboxForm(form => ({
      ...form, attendees: form.attendees.map((attendee, i) => i === index ? { ...attendee, ...change } : attendee)
    }));
  }

  async function handleReportIncident(e) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setSuccessMsg("");
    try {
      await hse.reportIncident(incidentForm);
      setSuccessMsg("HSE Incident / Near-Miss report registered in safety compliance audit vault.");
      setIncidentModalOpen(false);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <PageLoadingSkeleton />;

  const allPpeChecked = Boolean(
    ppeForm.hard_hat_pass &&
    ppeForm.metatarsal_boots_pass &&
    ppeForm.heavy_chemical_gloves_pass &&
    ppeForm.safety_glasses_pass &&
    ppeForm.high_vis_vest_pass &&
    ppeForm.respirator_mask_pass &&
    ppeForm.ear_protection_pass &&
    ppeForm.fall_arrest_harness_pass
  );

  return (
    <div className="space-y-6 p-6">
      <PageHeaderBanner
        title="HSE Compliance & Safety Gate Subsystem"
        subtitle="Record pre-dispatch PPE checks (S-11), daily toolbox talks and incidents."
      />

      {error && <ErrorBanner message={error} />}
      {successMsg && (
        <div className="p-4 rounded-md bg-emerald-50 dark:bg-emerald-950 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-sm">
          {successMsg}
        </div>
      )}

      {(!summary || missingLists.length > 0) && <div role="status" className="flex flex-wrap items-center gap-3 text-orac-warning-text">
        {!summary && <span>Summary unavailable.</span>}
        {missingLists.length > 0 && <span>Could not load {missingLists.map(key => TABS.find(tab => tab.id === key)?.label || key).join(", ")}.</span>}
        <Button type="button" variant="secondary" onClick={loadAll}>Retry loading records</Button>
      </div>}
      <TabNav tabs={TABS} activeId={activeTab} onChange={setActiveTab} />

      {activeTab === "overview" && (
        <div role="tabpanel" aria-labelledby="tab-overview" className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-gray-500 dark:text-gray-400">Total PPE Inspections</div>
              <div className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">{summary?.total_ppe_inspections ?? "—"}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-emerald-600 dark:text-emerald-400">Passed Inspections</div>
              <div className="mt-2 text-2xl font-bold text-emerald-700 dark:text-emerald-300">{summary?.passed_ppe_inspections ?? "—"}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-red-600 dark:text-red-400">Failed PPE inspections (S-11)</div>
              <div className="mt-2 text-2xl font-bold text-red-700 dark:text-red-300">{summary?.blocked_ppe_inspections ?? "—"}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-gray-500 dark:text-gray-400">Toolbox Talks</div>
              <div className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">{summary?.total_toolbox_talks ?? "—"}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-gray-500 dark:text-gray-400">Total Incidents</div>
              <div className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">{summary?.total_incidents ?? "—"}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-amber-600 dark:text-amber-400">Open Incidents</div>
              <div className="mt-2 text-2xl font-bold text-amber-600 dark:text-amber-300">{summary?.open_incidents ?? "—"}</div>
            </div>
          </div>

          <div className="p-6 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
            <SectionTitle title="Sensitive Control S-11: Pre-dispatch PPE checks" />
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              Check all eight PPE items before field work and resolve any failed item with the supervisor.
              The checklist records inspection results for review.
            </p>
          </div>
        </div>
      )}

      {activeTab === "ppe" && !missingLists.includes("ppe") && (
        <div role="tabpanel" aria-labelledby="tab-ppe" className="space-y-4">
          <div className="flex justify-between items-center">
            <SectionTitle title="Pre-Dispatch PPE Checklists (8-Point Safety Gate)" />
            <Button variant="primary" onClick={() => setPpeModalOpen(true)}>
              Conduct Pre-Dispatch Inspection
            </Button>
          </div>

          <RegisterTable download="ppe-checks"
            data={ppeList}
            keyField="id"
            columns={[
              { key: "checklist_number", label: "Checklist #" },
              {
                key: "inspected_at",
                label: "Inspected At",
                render: (val) => val ? new Date(val).toLocaleString() : "-"
              },
              { key: "technician_name", label: "Artisan / Technician" },
              { key: "site_location", label: "Mining Site" },
              { key: "supervisor_name", label: "Supervisor" },
              {
                key: "status",
                label: "Safety Status",
                render: (val) => (
                  <Badge variant={val === "PASSED" ? "success" : "danger"}>
                    {val}
                  </Badge>
                )
              },
              {
                key: "document",
                label: "Document",
                render: (_val, row) => (
                  <Button size="sm" variant="secondary" loading={downloadingDoc === `ppe_checklists:${row.id}`} onClick={() => handleDownloadDoc("ppe_checklists", row.id)}>
                    PDF
                  </Button>
                )
              }
            ]}
          />
        </div>
      )}

      {activeTab === "toolbox" && !missingLists.includes("toolbox") && (
        <div role="tabpanel" aria-labelledby="tab-toolbox" className="space-y-4">
          <div className="flex justify-between items-center">
            <SectionTitle title="Daily Toolbox Safety Talks Register" />
            <Button variant="primary" onClick={() => setToolboxModalOpen(true)}>
              Log Daily Toolbox Talk
            </Button>
          </div>

          <RegisterTable download="toolbox-talks"
            data={talks}
            keyField="id"
            columns={[
              { key: "talk_number", label: "Talk #" },
              { key: "talk_date", label: "Date" },
              { key: "site_location", label: "Mining Site" },
              { key: "topic", label: "Safety Topic" },
              { key: "supervisor_name", label: "Lead Supervisor" },
              {
                key: "attendees",
                label: "Attendees",
                render: (val) => Array.isArray(val) ? `${val.length} crew members` : "-"
              },
              {
                key: "document",
                label: "Document",
                render: (_val, row) => (
                  <Button size="sm" variant="secondary" loading={downloadingDoc === `toolbox_talks:${row.id}`} onClick={() => handleDownloadDoc("toolbox_talks", row.id)}>
                    PDF
                  </Button>
                )
              }
            ]}
          />
        </div>
      )}

      {activeTab === "actions" && !missingLists.includes("incidents") && <CorrectiveActionsPanel key={user.id} user={user} incidents={incidents} />}
      {activeTab === "incidents" && !missingLists.includes("incidents") && (
        <div role="tabpanel" aria-labelledby="tab-incidents" className="space-y-4">
          <div className="flex justify-between items-center">
            <SectionTitle title="HSE Incidents & Near-Misses Audit Log" />
            <Button variant="primary" onClick={() => setIncidentModalOpen(true)}>
              Report Incident / Near-Miss
            </Button>
          </div>

          <RegisterTable download="incidents"
            data={incidents}
            keyField="id"
            columns={[
              { key: "incident_number", label: "Incident #" },
              { key: "incident_date", label: "Date" },
              { key: "site_location", label: "Site Location" },
              {
                key: "severity",
                label: "Severity",
                render: (val) => (
                  <Badge variant={INCIDENT_SEVERITIES[val]?.variant || "neutral"}>
                    {INCIDENT_SEVERITIES[val]?.label || (val === "MEDICAL_TREATMENT" ? "Medical treatment" : "Classification not recorded")}
                  </Badge>
                )
              },
              { key: "description", label: "Incident Details" },
              { key: "status", label: "Status" },
              { key: "reported_by_name", label: "Reported By" },
              {
                key: "document",
                label: "Document",
                render: (_val, row) => (
                  <Button size="sm" variant="secondary" loading={downloadingDoc === `hse_incidents:${row.id}`} onClick={() => handleDownloadDoc("hse_incidents", row.id)}>
                    PDF
                  </Button>
                )
              }
            ]}
          />
        </div>
      )}

      {/* PPE Inspection Modal */}
      {ppeModalOpen && (
        <Modal isOpen={ppeModalOpen} title="Pre-Dispatch 8-Point PPE Inspection Gate (S-11)" onClose={() => setPpeModalOpen(false)}>
          <form onSubmit={handleRecordPpe} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="hse-technician-id" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Technician ID</label>
                <input id="hse-technician-id"
                  type="text"
                  required
                  value={ppeForm.technician_id}
                  onChange={(e) => setPpeForm({ ...ppeForm, technician_id: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="hse-technician-name" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Technician Name</label>
                <input id="hse-technician-name"
                  type="text"
                  required
                  value={ppeForm.technician_name}
                  onChange={(e) => setPpeForm({ ...ppeForm, technician_name: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="hse-dispatch-card-id" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Job Card ID</label>
                <input id="hse-dispatch-card-id"
                  type="text"
                  required
                  value={ppeForm.dispatch_card_id}
                  onChange={(e) => setPpeForm({ ...ppeForm, dispatch_card_id: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="hse-site-location" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Site Location</label>
                <input id="hse-site-location"
                  type="text"
                  required
                  value={ppeForm.site_location}
                  onChange={(e) => setPpeForm({ ...ppeForm, site_location: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
            </div>

            <div className="pt-2">
              <div className="text-sm font-semibold text-gray-900 dark:text-white mb-2">
                Mandatory 8-Point Physical PPE Checklist
              </div>
              <div className="space-y-2 border border-gray-200 dark:border-gray-700 rounded-md p-3 bg-gray-50 dark:bg-gray-800/50">
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.hard_hat_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, hard_hat_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>1. Hard Hat & Chin Strap (High-impact mining approved)</span>
                </label>
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.metatarsal_boots_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, metatarsal_boots_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>2. Metatarsal Guard Steel-Toe Safety Boots (Heavy slurry zone)</span>
                </label>
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.heavy_chemical_gloves_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, heavy_chemical_gloves_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>3. Heavy Chemical Nitrile Gloves (Cold vulcanizing adhesive & solvent safe)</span>
                </label>
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.safety_glasses_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, safety_glasses_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>4. Impact & Anti-Fog UV Safety Glasses</span>
                </label>
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.high_vis_vest_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, high_vis_vest_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>5. High-Visibility Reflective Vest / Overall (Mine standard class 3)</span>
                </label>
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.respirator_mask_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, respirator_mask_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>6. Half-Mask Respirator with Organic Vapor/Dust Dual Cartridge</span>
                </label>
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.ear_protection_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, ear_protection_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>7. Hearing Protection (NRR 25dB+ Earmuffs / Canal Plugs)</span>
                </label>
                <label className="flex items-center space-x-3 text-sm text-gray-800 dark:text-gray-200">
                  <input
                    type="checkbox"
                    checked={ppeForm.fall_arrest_harness_pass}
                    onChange={(e) => setPpeForm({ ...ppeForm, fall_arrest_harness_pass: e.target.checked })}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-orac-blue"
                  />
                  <span>8. Full-Body Double-Lanyard Fall Arrest Harness (Conveyor gantry safe)</span>
                </label>
              </div>
            </div>

            {!allPpeChecked && (
              <div className="p-3 rounded bg-red-50 dark:bg-red-950 border border-red-300 dark:border-red-800 text-red-800 dark:text-red-200 text-sm">
                All eight items must pass for this inspection to pass. Resolve any failed item with the supervisor.
              </div>
            )}

            <div className="flex justify-end space-x-3 pt-4 border-t border-gray-200 dark:border-gray-700">
              <Button variant="secondary" onClick={() => setPpeModalOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={submitting}>
                {submitting ? "Verifying..." : "Certify & Record Safety Gate"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Toolbox Talk Modal */}
      {toolboxModalOpen && (
        <Modal isOpen={toolboxModalOpen} title="Log Daily Toolbox Safety Talk" onClose={() => setToolboxModalOpen(false)}>
          <form onSubmit={handleCreateToolbox} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="hse-talk-date" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Talk Date</label>
                <input id="hse-talk-date"
                  type="date"
                  required
                  value={toolboxForm.talk_date}
                  onChange={(e) => setToolboxForm({ ...toolboxForm, talk_date: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="hse-site-location-2" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Site Location</label>
                <input id="hse-site-location-2"
                  type="text"
                  required
                  value={toolboxForm.site_location}
                  onChange={(e) => setToolboxForm({ ...toolboxForm, site_location: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label htmlFor="hse-safety-topic" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Safety Topic</label>
              <input id="hse-safety-topic"
                type="text"
                required
                value={toolboxForm.topic}
                onChange={(e) => setToolboxForm({ ...toolboxForm, topic: e.target.value })}
                className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>

            <fieldset className="space-y-3">
              <legend className="text-ux-label">Attendees</legend>
              {toolboxForm.attendees.map((attendee, index) => (
                <div key={index} className="space-y-2 rounded-md border border-orac-border-default p-3">
                  <Field id={`toolbox-attendee-id-${index}`} label="Attendee technician ID" required>
                    <Input id={`toolbox-attendee-id-${index}`} required value={attendee.technician_id}
                      onChange={event => updateToolboxAttendee(index, { technician_id: event.target.value })} />
                  </Field>
                  <Field id={`toolbox-attendee-name-${index}`} label="Attendee name" required>
                    <Input id={`toolbox-attendee-name-${index}`} required value={attendee.name}
                      onChange={event => updateToolboxAttendee(index, { name: event.target.value })} />
                  </Field>
                  <label className="inline-flex items-center gap-2">
                    <Input type="checkbox" className="!w-auto" checked={attendee.signature_present}
                      onChange={event => updateToolboxAttendee(index, { signature_present: event.target.checked })} />
                    Signature on file
                  </label>
                  {toolboxForm.attendees.length > 1 && (
                    <Button type="button" variant="ghost" onClick={() => setToolboxForm(form => ({
                      ...form, attendees: form.attendees.filter((_, i) => i !== index)
                    }))}>Remove attendee</Button>
                  )}
                </div>
              ))}
              <Button type="button" onClick={() => setToolboxForm(form => ({
                ...form, attendees: [...form.attendees, emptyAttendee()]
              }))}>Add attendee</Button>
            </fieldset>

            <div>
              <label htmlFor="hse-hazards-identified" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Hazards Identified</label>
              <textarea id="hse-hazards-identified"
                required
                rows={2}
                value={toolboxForm.hazards_identified}
                onChange={(e) => setToolboxForm({ ...toolboxForm, hazards_identified: e.target.value })}
                className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>

            <div>
              <label htmlFor="hse-control-measures-impleme" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Control Measures Implemented</label>
              <textarea id="hse-control-measures-impleme"
                required
                rows={2}
                value={toolboxForm.control_measures}
                onChange={(e) => setToolboxForm({ ...toolboxForm, control_measures: e.target.value })}
                className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>

            <div className="flex justify-end space-x-3 pt-4 border-t border-gray-200 dark:border-gray-700">
              <Button variant="secondary" onClick={() => setToolboxModalOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={submitting}>
                {submitting ? "Saving..." : "Record Toolbox Talk"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {/* Incident Report Modal */}
      {incidentModalOpen && (
        <Modal isOpen={incidentModalOpen} title="Log HSE Incident / Near-Miss Report" onClose={() => setIncidentModalOpen(false)}>
          <form onSubmit={handleReportIncident} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor="hse-incident-date" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Incident Date</label>
                <input id="hse-incident-date"
                  type="date"
                  required
                  value={incidentForm.incident_date}
                  onChange={(e) => setIncidentForm({ ...incidentForm, incident_date: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="hse-site-location-3" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Site Location</label>
                <input id="hse-site-location-3"
                  type="text"
                  required
                  value={incidentForm.site_location}
                  onChange={(e) => setIncidentForm({ ...incidentForm, site_location: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
              <Field id="hse-incident-severity" label="Severity" hint="Choose the recorded incident classification. If unsure, check with HSE before submitting. Medical treatment is proposed and under HSE review.">
                <select
                  id="hse-incident-severity"
                  value={incidentForm.severity}
                  onChange={(e) => setIncidentForm({ ...incidentForm, severity: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                >
                  {Object.entries(INCIDENT_SEVERITIES).map(([code, { label }]) => (
                    <option key={code} value={code}>{label}</option>
                  ))}
                </select>
              </Field>
            </div>

            <div>
              <label htmlFor="hse-incident-description" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Incident Description</label>
              <textarea id="hse-incident-description"
                required
                rows={2}
                value={incidentForm.description}
                onChange={(e) => setIncidentForm({ ...incidentForm, description: e.target.value })}
                className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>

            <div>
              <label htmlFor="hse-immediate-action-taken" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Immediate Action Taken</label>
              <textarea id="hse-immediate-action-taken"
                required
                rows={2}
                value={incidentForm.immediate_action_taken}
                onChange={(e) => setIncidentForm({ ...incidentForm, immediate_action_taken: e.target.value })}
                className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="hse-root-cause-optional" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Root Cause (Optional)</label>
                <input id="hse-root-cause-optional"
                  type="text"
                  value={incidentForm.root_cause}
                  onChange={(e) => setIncidentForm({ ...incidentForm, root_cause: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
              <div>
                <label htmlFor="hse-corrective-action-option" className="block text-sm font-medium text-gray-700 dark:text-gray-300">Corrective Action (Optional)</label>
                <input id="hse-corrective-action-option"
                  type="text"
                  value={incidentForm.corrective_preventative_action}
                  onChange={(e) => setIncidentForm({ ...incidentForm, corrective_preventative_action: e.target.value })}
                  className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                />
              </div>
            </div>

            <div className="flex justify-end space-x-3 pt-4 border-t border-gray-200 dark:border-gray-700">
              <Button variant="secondary" onClick={() => setIncidentModalOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={submitting}>
                {submitting ? "Filing..." : "Register Incident"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
