import React, { useEffect, useRef, useState } from "react";
import { collections, surveys } from "../api/client.js";
import SearchableSelect from "../components/SearchableSelect.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import { EMPTY_OPTIONS, FIELD_IDS, clientChoices, emptyMessage, equipmentChoices, normaliseOptions, reconcileSelection, selectClient, selectEquipment, selectSite, siteChoices, toPayload, validateBooking } from "./surveyBookingModel.js";
import DataTable from "../components/DataTable.jsx";
import Modal from "../components/Modal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import TabNav from "../components/TabNav.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import Button from "../components/ui/Button.jsx";
import Badge from "../components/ui/Badge.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";

const TABS = [
  { id: "overview", label: "Overview & Metrics" },
  { id: "surveys", label: "Technical Consultations" },
  { id: "room", label: "WebRTC Consultation & Notes" },
  { id: "ai_minutes", label: "Dash AI Minutes & Quotations" }
];

const surveyDateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Harare",
  dateStyle: "medium",
  timeStyle: "short"
});

function formatSurveyTime(value) {
  if (!value) return "";
  // Match the booking API's interpretation of an offset-free Zimbabwe slot.
  const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
    ? Date.parse(value + "+02:00")
    : Date.parse(value);
  return Number.isFinite(timestamp) ? surveyDateTime.format(timestamp) : "";
}

function formatCurrency(val) {
  const num = Number(val) || 0;
  return `USD $${num.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function VirtualSurveysPage({ user }) {
  const [activeTab, setActiveTab] = useState("overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const [summary, setSummary] = useState(null);
  const [surveyList, setSurveyList] = useState([]);
  const [selectedSurveyId, setSelectedSurveyId] = useState(null);
  const [pendingSurveyId, setPendingSurveyId] = useState(null);
  const switchDialog = useRef(null);
  const switchTrigger = useRef(null);
  const selectedSurvey = surveyList.find((survey) => survey.id === selectedSurveyId) ?? null;

  // Modals & submittals
  const [bookModalOpen, setBookModalOpen] = useState(false);
  const [bookError, setBookError] = useState("");
  const [meetingLink, setMeetingLink] = useState(null);
  const [joining, setJoining] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [extractingAi, setExtractingAi] = useState(false);
  const [surveyAiResult, setAiResult] = useState(null);
  const aiResult = surveyAiResult?.surveyId === selectedSurvey?.id ? surveyAiResult?.result : null;

  // Booking Form
  const [bookForm, setBookForm] = useState({
    client_id: "",
    client_name: "",
    mine_site_id: "",
    equipment_tag_id: "",
    equipment_tag_name: "",
    mine_site: "",
    scheduled_at: "",
    duration_minutes: 60,
    host_specialist_id: user?.id || "u-specialist",
    host_specialist_name: user?.name || "Lead Rubber Lining Specialist",
    client_engineer_name: "",
    client_engineer_email: ""
  });

  const [bookOptions, setBookOptions] = useState(EMPTY_OPTIONS);
  const [optionsState, setOptionsState] = useState("idle");
  const [optionsNotice, setOptionsNotice] = useState("");
  const [fieldErrors, setFieldErrors] = useState([]);
  const errorSummaryRef = useRef(null);

  async function loadBookingOptions() {
    setOptionsState("loading");
    try {
      const next = normaliseOptions(await collections.list("surveys/booking-options"));
      setBookOptions(next);
      // Keep what the person already typed; only drop choices the server no longer offers.
      setBookForm((previous) => {
        const { form, cleared } = reconcileSelection(previous, next);
        setOptionsNotice(cleared.length ? `The ${cleared.join(", ")} you chose is no longer available. Choose again.` : "");
        return form;
      });
      setOptionsState("ready");
    } catch {
      setOptionsState("error");
    }
  }

  useEffect(() => {
    if (bookModalOpen) loadBookingOptions();
    else { setFieldErrors([]); setOptionsNotice(""); }
  }, [bookModalOpen]);

  useEffect(() => {
    if (fieldErrors.length) errorSummaryRef.current?.focus();
  }, [fieldErrors]);

  function fieldError(field) {
    return fieldErrors.find((item) => item.field === field)?.message || "";
  }

  const [evidenceDraft, setEvidenceDraft] = useState(null);
  const draft = selectedSurvey && evidenceDraft?.surveyId === selectedSurvey.id ? evidenceDraft : null;
  const savedNotes = {
    wear_assessment_notes: selectedSurvey?.wear_assessment_notes ?? "",
    wear_depth_mm: selectedSurvey?.wear_depth_mm == null ? "" : String(selectedSurvey.wear_depth_mm),
    recommended_lining_spec: selectedSurvey?.recommended_lining_spec ?? ""
  };
  const savedTranscript = selectedSurvey?.ai_minutes_transcript ?? "";
  const notesForm = draft?.notes ?? savedNotes;
  const transcriptText = draft?.transcript ?? savedTranscript;
  const hasUnsavedEvidence = Object.keys(savedNotes).some((field) => notesForm[field] !== savedNotes[field])
    || transcriptText !== savedTranscript;
  const surveyBusy = submitting || extractingAi || joining;

  function updateEvidence(patch) {
    setEvidenceDraft((previous) => ({
      ...(previous?.surveyId === selectedSurveyId ? previous : {}),
      ...patch,
      surveyId: selectedSurveyId
    }));
  }

  function handleSurveyChange(event) {
    const nextId = event.target.value;
    if (surveyBusy || nextId === selectedSurveyId) return;
    if (hasUnsavedEvidence) {
      switchTrigger.current = event.currentTarget;
      setPendingSurveyId(nextId);
      switchDialog.current.showModal();
      return;
    }
    switchSurvey(nextId);
  }

  function closeSwitchDialog() {
    switchDialog.current.close();
    setPendingSurveyId(null);
    switchTrigger.current?.focus();
  }

  function switchSurvey(nextId) {
    setEvidenceDraft(null);
    setAiResult(null);
    setMeetingLink(null);
    setError("");
    setSuccessMsg("");
    setSelectedSurveyId(nextId);
  }

  async function loadAll(preferredSurveyId) {
    setLoading(true);
    setError("");
    try {
      const [sumRes, surveysRes] = await Promise.all([
        surveys.getSummary().catch(() => null),
        surveys.listSurveys()
      ]);
      setSummary(sumRes);
      const records = surveysRes || [];
      setSurveyList(records);
      setSelectedSurveyId((id) => {
        const preferred = preferredSurveyId ?? id;
        return records.some((record) => record.id === preferred) ? preferred : records[0]?.id ?? null;
      });
    } catch (err) {
      setError(err.message || "Failed to load technical surveys");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleBookSurvey(e) {
    e.preventDefault();
    const problems = validateBooking(bookForm);
    setFieldErrors(problems);
    if (problems.length) return;
    setSubmitting(true);
    setBookError("");
    setError("");
    setSuccessMsg("");
    try {
      const res = await surveys.bookSurvey(toPayload(bookForm));
      const record = res.data ?? res;
      const scheduledTime = formatSurveyTime(record.scheduled_at);
      setSuccessMsg(record.meeting_is_mock
        ? "Survey saved for local testing. Live video is unavailable."
        : scheduledTime
          ? `Virtual Technical Survey booked for ${scheduledTime} (Zimbabwe time).`
          : "Virtual Technical Survey booked.");
      setBookModalOpen(false);
      setBookForm((previous) => ({ ...previous, scheduled_at: "" }));
      setFieldErrors([]);
      if (!hasUnsavedEvidence && record.id) {
        setEvidenceDraft(null);
        setAiResult(null);
        setMeetingLink(null);
      }
      await loadAll(hasUnsavedEvidence ? undefined : record.id);
    } catch (err) {
      setBookError(err.message || "The survey could not be booked. Check the details and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleJoinSurvey() {
    if (!selectedSurvey) return;
    setJoining(true);
    setError("");
    try {
      const response = await surveys.getMeetingAccess(selectedSurvey.id);
      const { room_url, token, is_mock } = response.data ?? response;
      if (is_mock || !room_url || !token) {
        throw new Error("Live video is unavailable for this survey.");
      }
      const url = new URL(room_url);
      if (url.protocol !== "https:" || !url.hostname.endsWith(".daily.co") || url.username || url.password || url.port) {
        throw new Error("The video provider returned an invalid room address.");
      }
      url.searchParams.set("t", token);
      setMeetingLink({ surveyId: selectedSurvey.id, url: url.href });
    } catch (err) {
      setError(err.message || "Could not open the video consultation.");
    } finally {
      setJoining(false);
    }
  }


  async function handleSaveNotes(e) {
    e.preventDefault();
    if (!selectedSurvey || surveyBusy) return;
    const wearDepth = Number(notesForm.wear_depth_mm);
    const observations = notesForm.wear_assessment_notes.trim();
    const specification = notesForm.recommended_lining_spec.trim();
    if (!notesForm.wear_depth_mm.trim() || !Number.isFinite(wearDepth) || wearDepth < 0 || observations.length < 3 || !specification) {
      setSuccessMsg("");
      setError("Enter a nonnegative wear depth, observation notes and a lining specification.");
      return;
    }
    setSubmitting(true);
    setError("");
    setSuccessMsg("");
    try {
      const saved = await surveys.completeSurvey(selectedSurvey.id, {
        wear_assessment_notes: observations,
        wear_depth_mm: wearDepth,
        recommended_lining_spec: specification
      });
      setSurveyList((records) => records.map((record) => record.id === saved.id ? saved : record));
      updateEvidence({ notes: null });
      setSuccessMsg("Equipment wear observation notes saved and survey marked completed.");
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExtractAiScope(e) {
    e.preventDefault();
    if (!selectedSurvey || surveyBusy) return;
    const transcript = transcriptText.trim();
    if (transcript.length < 5) {
      setSuccessMsg("");
      setError("Enter the survey transcript before extracting quotation scope.");
      return;
    }
    setExtractingAi(true);
    setAiResult(null);
    setError("");
    setSuccessMsg("");
    try {
      const result = await surveys.extractAiScope(selectedSurvey.id, {
        transcript_text: transcript,
        auto_create_quote: true
      });
      setSurveyList((records) => records.map((record) => record.id === result.survey?.id ? result.survey : record));
      updateEvidence({ transcript: null });
      setAiResult({ surveyId: selectedSurvey.id, result });
      setSuccessMsg("Dash AI extracted equipment wear scope and pre-populated USD Draft Quotation!");
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setExtractingAi(false);
    }
  }

  if (loading) return <PageLoadingSkeleton />;

  return (
    <div className="space-y-6 p-6">
      <PageHeaderBanner
        title="Virtual Technical Surveys & AI Minutes Subsystem"
        subtitle="Manage remote engineering video consultations via Daily.co WebRTC, CAD wear inspections for heavy mining clients, and Dash AI automated quotation scope extraction in USD."
      />

      {error && <ErrorBanner message={error} />}
      {successMsg && (
        <div className="p-4 rounded-md bg-emerald-50 dark:bg-emerald-950 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-sm">
          {successMsg}
        </div>
      )}

      <TabNav tabs={TABS} activeTab={activeTab} onChange={setActiveTab} />

      {activeTab === "overview" && (
        <div role="tabpanel" aria-labelledby="tab-overview" className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-gray-500 dark:text-gray-400">Total Consultations</div>
              <div className="mt-2 text-2xl font-bold text-gray-900 dark:text-white">{summary?.total_surveys || 0}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-amber-600 dark:text-amber-400">Scheduled Surveys</div>
              <div className="mt-2 text-2xl font-bold text-amber-600 dark:text-amber-300">{summary?.scheduled_surveys || 0}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-emerald-600 dark:text-emerald-400">Completed Surveys</div>
              <div className="mt-2 text-2xl font-bold text-emerald-700 dark:text-emerald-300">{summary?.completed_surveys || 0}</div>
            </div>
            <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
              <div className="text-sm font-medium text-orac-blue">Quotes Drafted via AI</div>
              <div className="mt-2 text-2xl font-bold text-orac-navy dark:text-white">{summary?.quotes_drafted_from_ai || 0}</div>
            </div>
          </div>

          <div className="p-6 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
            <SectionTitle title="Remote Technical Equipment Inspection & Quotation Pipeline" />
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              Mining operations at remote sites (such as Zimplats Ngezi/SMC, Unki Concentrator in Shurugwi, and Mimosa Flotation in Zvishavane)
              frequently experience wear crises on slurry pumps, cyclones, and conveyor chutes.
              Using <strong>Virtual Technical Surveys</strong>, mine plant engineers meet with ORAC technical specialists over encrypted WebRTC video,
              inspect CAD drawings and wall-thickness ultrasound data in real time, and trigger <strong>Dash AI</strong> to automatically generate structured commercial quotations.
            </p>
          </div>
        </div>
      )}

      {activeTab === "surveys" && (
        <div role="tabpanel" aria-labelledby="tab-surveys" className="space-y-4">
          <div className="flex justify-between items-center">
            <SectionTitle title="Technical Consultation Appointments" />
            <Button variant="primary" onClick={() => {
              setBookError("");
              setBookModalOpen(true);
            }}>
              Book Technical Survey
            </Button>
          </div>

          <DataTable
            data={surveyList}
            keyField="id"
            columns={[
              { key: "survey_number", label: "Survey #" },
              { key: "client_name", label: "Client" },
              { key: "equipment_tag_name", label: "Equipment Inspected" },
              { key: "mine_site", label: "Mining Site" },
              {
                key: "scheduled_at",
                label: "Scheduled (Zimbabwe time)",
                render: (val) => formatSurveyTime(val) || "-"
              },
              { key: "host_specialist_name", label: "Lead Specialist" },
              {
                key: "status",
                label: "Status",
                render: (val) => (
                  <Badge variant={val === "COMPLETED" ? "success" : val === "SCHEDULED" ? "warning" : "default"}>
                    {val}
                  </Badge>
                )
              },
              {
                key: "linked_quote_id",
                label: "Linked Quote",
                render: (val) => val ? (
                  <Badge variant="info">Quote Linked</Badge>
                ) : (
                  <span className="text-gray-400 text-sm">None</span>
                )
              }
            ]}
          />
        </div>
      )}

      {activeTab === "room" && (
        <div role="tabpanel" aria-labelledby="tab-room" className="space-y-6">
          <div className="flex justify-between items-center">
            <SectionTitle title="Live Consultation Room & Inspection Observations" />
            {surveyList.length > 0 && (
              <select
                value={selectedSurvey?.id || ""}
                onChange={handleSurveyChange}
                aria-label="Survey for consultation and notes"
                disabled={surveyBusy}
                className="rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-1.5 text-sm text-gray-900 dark:text-white"
              >
                {surveyList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.survey_number} &mdash; {s.client_name} ({s.equipment_tag_name})
                  </option>
                ))}
              </select>
            )}
          </div>

          {selectedSurvey ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* WebRTC Video Room Launcher */}
              <div className="p-6 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 space-y-4">
                <div className="text-base font-semibold text-gray-900 dark:text-white">
                  WebRTC Meeting: {selectedSurvey.meeting_room_name || selectedSurvey.survey_number}
                </div>
                <div className="text-sm text-gray-600 dark:text-gray-300">
                  Target Equipment: <strong>{selectedSurvey.equipment_tag_name}</strong> at <strong>{selectedSurvey.mine_site}</strong>
                </div>
                <div className="pt-2">
                  <Button variant="primary" onClick={handleJoinSurvey} disabled={joining}>
                    {joining ? "Checking access..." : "Join Video Consultation"}
                  </Button>
                </div>
              </div>


              {/* Wear Assessment Observation Notes Form */}
              <div className="p-6 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
                <div className="text-base font-semibold text-gray-900 dark:text-white mb-4">
                  Engineer Physical Wear Assessment Notes
                </div>
                <form onSubmit={handleSaveNotes} className="space-y-4">
                  <div>
                    <label htmlFor="survey-wear-depth" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Wear Depth Measurement (mm)
                    </label>
                    <input
                      type="number"
                      id="survey-wear-depth"
                      step="0.1"
                      min="0"
                      disabled={surveyBusy}
                      required
                      value={notesForm.wear_depth_mm}
                      onChange={(e) => updateEvidence({ notes: { ...notesForm, wear_depth_mm: e.target.value } })}
                      className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label htmlFor="survey-lining-spec" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Recommended Lining Specification
                    </label>
                    <input
                      type="text"
                      id="survey-lining-spec"
                      placeholder="Enter the recommended material and thickness"
                      disabled={surveyBusy}
                      required
                      value={notesForm.recommended_lining_spec}
                      onChange={(e) => updateEvidence({ notes: { ...notesForm, recommended_lining_spec: e.target.value } })}
                      className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                    />
                  </div>

                  <div>
                    <label htmlFor="survey-observation-notes" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Wear Assessment Observation Notes
                    </label>
                    <textarea
                      id="survey-observation-notes"
                      placeholder="Describe what you observed and where"
                      disabled={surveyBusy}
                      required
                      minLength={3}
                      rows={3}
                      value={notesForm.wear_assessment_notes}
                      onChange={(e) => updateEvidence({ notes: { ...notesForm, wear_assessment_notes: e.target.value } })}
                      className="mt-1 block w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                    />
                  </div>

                  <div className="flex justify-end pt-2">
                    <Button variant="primary" type="submit" disabled={surveyBusy}>
                      {submitting ? "Saving Notes..." : "Save and mark completed"}
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          ) : (
            <div className="p-8 text-center text-gray-500 text-sm">
              No technical surveys found. Please book a survey first.
            </div>
          )}
        </div>
      )}

      {activeTab === "ai_minutes" && (
        <div role="tabpanel" aria-labelledby="tab-ai_minutes" className="space-y-6">
          <div className="flex justify-between items-center">
            <SectionTitle title="Dash AI Technical Minutes & Quotation Scope Extractor" />
            {surveyList.length > 0 && (
              <select
                value={selectedSurvey?.id || ""}
                onChange={handleSurveyChange}
                aria-label="Survey for transcript"
                disabled={surveyBusy}
                className="rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-1.5 text-sm text-gray-900 dark:text-white"
              >
                {surveyList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.survey_number} &mdash; {s.client_name} ({s.equipment_tag_name})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="p-6 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 space-y-4">
            <label htmlFor="survey-transcript" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              Technical Consultation Discussion Transcript / Audio Minutes
            </label>
            <textarea
              id="survey-transcript"
              placeholder="Paste the transcript from this consultation"
              disabled={surveyBusy || !selectedSurvey}
              rows={5}
              value={transcriptText}
              onChange={(e) => updateEvidence({ transcript: e.target.value })}
              className="w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm font-mono text-gray-900 dark:text-white"
            />

            <div className="flex justify-end pt-2">
              <Button variant="primary" onClick={handleExtractAiScope} disabled={surveyBusy || !selectedSurvey}>
                {extractingAi ? "Analyzing with Dash AI..." : "Extract Industrial Scope & Generate USD Quote"}
              </Button>
            </div>
          </div>

          {aiResult && (
            <div className="space-y-6">
              <div className="p-6 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30">
                <div className="text-base font-bold text-emerald-900 dark:text-emerald-100">
                  AI Scope Extracted Successfully &mdash; Quotation Created
                </div>
                <div className="mt-2 grid grid-cols-1 md:grid-cols-3 gap-4 text-sm text-emerald-800 dark:text-emerald-200">
                  <div>
                    <span className="font-semibold">Measured Wear:</span> {aiResult.extracted_scope?.measured_wear_depth_mm} mm
                  </div>
                  <div>
                    <span className="font-semibold">Recommended Spec:</span> {aiResult.extracted_scope?.recommended_lining_spec}
                  </div>
                  <div>
                    <span className="font-semibold">Quotation Total:</span> {formatCurrency(aiResult.extracted_scope?.total_estimated_usd)}
                  </div>
                </div>
                {aiResult.created_quote && (
                  <div className="mt-4 p-3 rounded bg-white dark:bg-gray-900 border border-emerald-300 dark:border-emerald-700 text-sm">
                    <strong>Draft Quotation:</strong> {aiResult.created_quote.quote_number} (Status: {aiResult.created_quote.status}, Currency: {aiResult.created_quote.currency})
                  </div>
                )}
              </div>

              {aiResult.extracted_scope?.suggested_line_items && (
                <div className="p-6 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 space-y-4">
                  <div className="text-base font-semibold text-gray-900 dark:text-white">
                    Pre-Populated Quotation Line Items (Strict USD Billing S-08)
                  </div>
                  <DataTable
                    data={aiResult.extracted_scope.suggested_line_items}
                    keyField="item_code"
                    columns={[
                      { key: "item_code", label: "Item Code" },
                      { key: "description", label: "Description" },
                      { key: "quantity", label: "Quantity" },
                      { key: "unit_of_measure", label: "UOM" },
                      {
                        key: "unit_price",
                        label: "Unit Price",
                        render: (val) => formatCurrency(val)
                      },
                      {
                        key: "total_price",
                        label: "Total Price",
                        render: (val) => formatCurrency(val)
                      }
                    ]}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <dialog ref={switchDialog} aria-labelledby="survey-switch-title" aria-describedby="survey-switch-description"
        onCancel={(event) => { event.preventDefault(); closeSwitchDialog(); }}
        className="m-auto w-[min(90vw,28rem)] rounded-lg bg-orac-surface p-5 text-orac-text-primary shadow-xl backdrop:bg-black/40">
        <h2 id="survey-switch-title" className="text-lg font-semibold">Switch survey?</h2>
        <p id="survey-switch-description" className="mt-2 text-ux-secondary">Discard your unsaved changes and switch surveys?</p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button autoFocus onClick={closeSwitchDialog}>Keep editing</Button>
          <Button variant="danger" onClick={() => {
            const nextId = pendingSurveyId;
            closeSwitchDialog();
            if (nextId && !surveyBusy) switchSurvey(nextId);
          }}>Discard and switch</Button>
        </div>
      </dialog>

      {/* Book Survey Modal */}
      {bookModalOpen && (
        <Modal isOpen nativeDialog title="Book Virtual Technical Survey Appointment" onClose={() => {
          if (!submitting) setBookModalOpen(false);
        }}>
          <form onSubmit={handleBookSurvey} noValidate className="space-y-4">
            {fieldErrors.length > 0 && (
              <div ref={errorSummaryRef} tabIndex={-1} role="alert" aria-labelledby="survey-error-title" className="rounded-lg border-2 border-orac-danger-text p-3">
                <h3 id="survey-error-title" className="text-ux-label font-semibold text-orac-danger-text">There is a problem</h3>
                <ul className="mt-1 list-disc pl-5 text-ux-body">
                  {fieldErrors.map((item) => (
                    <li key={item.field}>
                      <a href={`#${FIELD_IDS[item.field]}`} className="underline" onClick={(event) => { event.preventDefault(); document.getElementById(FIELD_IDS[item.field])?.focus(); }}>{item.message}</a>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {bookError && <ErrorBanner message={bookError} />}
            {optionsState === "loading" && <p role="status" className="text-ux-secondary text-orac-text-muted">Loading clients, sites and equipment…</p>}
            {optionsState === "error" && (
              <div role="alert" className="rounded-lg border border-orac-border-strong p-3 text-ux-body">
                <p>The client, site and equipment lists could not load. What you have entered is kept.</p>
                <Button variant="secondary" onClick={loadBookingOptions}>Try again</Button>
              </div>
            )}
            {optionsNotice && <p role="status" className="text-ux-secondary text-orac-text-muted">{optionsNotice}</p>}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field id="survey-client" label="Client" required hint={emptyMessage(bookOptions, bookForm, "client") || "Only clients you can book for are listed"} error={fieldError("client_id")}>
                <SearchableSelect
                  id="survey-client"
                  ariaLabel="Client"
                  options={clientChoices(bookOptions)}
                  value={bookForm.client_id}
                  onChange={(value) => setBookForm((f) => selectClient(f, bookOptions, value))}
                  placeholder="Select..."
                  emptyLabel={emptyMessage(bookOptions, bookForm, "client") || "No matches"}
                  disabled={optionsState !== "ready" || !true}
                />
              </Field>
              <Field id="survey-site" label="Site" required hint={emptyMessage(bookOptions, bookForm, "site") || "Sites of the chosen client"} error={fieldError("mine_site_id")}>
                <SearchableSelect
                  id="survey-site"
                  ariaLabel="Site"
                  options={siteChoices(bookOptions, bookForm.client_id)}
                  value={bookForm.mine_site_id}
                  onChange={(value) => setBookForm((f) => selectSite(f, bookOptions, value))}
                  placeholder="Select..."
                  emptyLabel={emptyMessage(bookOptions, bookForm, "site") || "No matches"}
                  disabled={optionsState !== "ready" || !bookForm.client_id}
                />
              </Field>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field id="survey-equipment" label="Equipment" required hint={emptyMessage(bookOptions, bookForm, "equipment") || "Equipment at the chosen site"} error={fieldError("equipment_tag_id")}>
                <SearchableSelect
                  id="survey-equipment"
                  ariaLabel="Equipment"
                  options={equipmentChoices(bookOptions, bookForm.mine_site_id)}
                  value={bookForm.equipment_tag_id}
                  onChange={(value) => setBookForm((f) => selectEquipment(f, bookOptions, value))}
                  placeholder="Select..."
                  emptyLabel={emptyMessage(bookOptions, bookForm, "equipment") || "No matches"}
                  disabled={optionsState !== "ready" || !bookForm.mine_site_id}
                />
              </Field>
              <Field id="survey-scheduled-at" label="Scheduled date and time (Zimbabwe)" required error={fieldError("scheduled_at")}
                hint={`Choose a future time in Zimbabwe (CAT)${formatSurveyTime(bookForm.scheduled_at) ? `. Selected: ${formatSurveyTime(bookForm.scheduled_at)}` : ""}`}>
                <Input id="survey-scheduled-at" type="datetime-local" value={bookForm.scheduled_at} onChange={(e) => setBookForm({ ...bookForm, scheduled_at: e.target.value })} />
              </Field>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Field id="survey-engineer-name" label="Client engineer name" required error={fieldError("client_engineer_name")}>
                <Input id="survey-engineer-name" autoComplete="off" value={bookForm.client_engineer_name} onChange={(e) => setBookForm({ ...bookForm, client_engineer_name: e.target.value })} />
              </Field>
              <Field id="survey-engineer-email" label="Client engineer email (optional)">
                <Input id="survey-engineer-email" type="email" autoComplete="off" value={bookForm.client_engineer_email} onChange={(e) => setBookForm({ ...bookForm, client_engineer_email: e.target.value })} />
              </Field>
            </div>

            <div className="flex justify-end space-x-3 pt-4 border-t border-gray-200 dark:border-gray-700">
              <Button variant="secondary" disabled={submitting} onClick={() => setBookModalOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={submitting || optionsState !== "ready"}>
                {submitting ? "Booking Room..." : "Book Survey Appointment"}
              </Button>
            </div>
          </form>
        </Modal>
      )}

      {meetingLink?.surveyId === selectedSurvey?.id && meetingLink && (
        <Modal isOpen title="Join private consultation" onClose={() => setMeetingLink(null)}>
          <div className="space-y-4">
            <p>Open Daily to check your camera and microphone and join the consultation.</p>
            <a
              className="inline-flex rounded-md bg-orac-blue px-4 py-2 font-medium text-white"
              href={meetingLink.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open video consultation
            </a>
          </div>
        </Modal>
      )}

    </div>
  );
}
