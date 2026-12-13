import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { canAccessRoute } from "../accessPolicy.js";
import { collections, surveys } from "../api/client.js";
import SearchableSelect from "../components/SearchableSelect.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import Select from "../components/ui/Select.jsx";
import Textarea from "../components/ui/Textarea.jsx";
import { EMPTY_OPTIONS, FIELD_IDS, clientChoices, emptyMessage, equipmentChoices, normaliseOptions, reconcileSelection, selectClient, selectEquipment, selectSite, siteChoices, toPayload, validateBooking, surveyStartMs, nextScheduledSurvey, canRequestSurveyRoom } from "./surveyBookingModel.js";
import DataTable from "../components/DataTable.jsx";
import Modal from "../components/Modal.jsx";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import TabNav from "../components/TabNav.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import Button from "../components/ui/Button.jsx";
import Badge from "../components/ui/Badge.jsx";
import SectionTitle from "../components/ui/SectionTitle.jsx";

const TABS = [
  { id: "surveys", label: "Schedule" },
  { id: "room", label: "Survey details" }
];

const surveyDateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Harare",
  dateStyle: "medium",
  timeStyle: "short"
});

function formatSurveyTime(value) {
  const timestamp = surveyStartMs(value);
  return Number.isFinite(timestamp) ? surveyDateTime.format(timestamp) : "";
}

export default function VirtualSurveysPage({ user }) {
  const [activeTab, setActiveTab] = useState("surveys");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(interval);
  }, []);

  const [surveyList, setSurveyList] = useState([]);
  const [selectedSurveyId, setSelectedSurveyId] = useState(null);
  const [pendingSurveyId, setPendingSurveyId] = useState(null);
  const switchDialog = useRef(null);
  const switchTrigger = useRef(null);
  const selectedSurvey = surveyList.find((survey) => survey.id === selectedSurveyId) ?? null;
  const nextSurvey = nextScheduledSurvey(surveyList, now);

  // Modals & submittals
  const [bookModalOpen, setBookModalOpen] = useState(false);
  const [bookError, setBookError] = useState("");
  const [meetingLink, setMeetingLink] = useState(null);
  const [joining, setJoining] = useState(false);
  const [submitting, setSubmitting] = useState(false);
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
  const legacyEstimate = Boolean(selectedSurvey?.ai_extracted_scope && !selectedSurvey.notes_reviewed_at);
  const canEditNotes = user?.role !== "Client Viewer" && selectedSurvey?.status !== "CANCELLED";
  const canQuote = canAccessRoute(user?.role, "/quotations");
  const savedNotes = {
    wear_assessment_notes: selectedSurvey?.wear_assessment_notes ?? "",
    wear_depth_mm: legacyEstimate || selectedSurvey?.wear_depth_mm == null ? "" : String(selectedSurvey.wear_depth_mm),
    recommended_lining_spec: legacyEstimate ? "" : (selectedSurvey?.recommended_lining_spec ?? "")
  };
  const notesForm = draft?.notes ?? savedNotes;
  const hasUnsavedEvidence = Object.keys(savedNotes).some((field) => notesForm[field] !== savedNotes[field]);
  const surveyBusy = submitting || joining;

  function updateEvidence(patch) {
    setEvidenceDraft((previous) => ({
      ...(previous?.surveyId === selectedSurveyId ? previous : {}),
      ...patch,
      surveyId: selectedSurveyId
    }));
  }

  function openSurvey(nextId, trigger) {
    if (surveyBusy) return;
    if (nextId === selectedSurveyId) {
      setActiveTab("room");
      return;
    }
    if (hasUnsavedEvidence) {
      switchTrigger.current = trigger;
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
    setMeetingLink(null);
    setError("");
    setSuccessMsg("");
    setSelectedSurveyId(nextId);
    setActiveTab("room");
  }

  async function loadAll(preferredSurveyId) {
    setLoading(true);
    setError("");
    setLoadError("");
    try {
      const surveysRes = await surveys.listSurveys();
      const records = Array.isArray(surveysRes) ? surveysRes : [];
      setSurveyList(records);
      if (preferredSurveyId) {
        if (records.some(record => record.id === preferredSurveyId)) setActiveTab("room");
        else setError("The requested survey is unavailable. Choose an appointment from the schedule.");
      }
      setNow(Date.now());
      setSelectedSurveyId((id) => {
        const preferred = preferredSurveyId ?? id;
        return records.some((record) => record.id === preferred) ? preferred : (nextScheduledSurvey(records)?.id ?? records[0]?.id ?? null);
      });
    } catch (err) {
      setLoadError(err.message || "Virtual surveys could not load.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const linked = new URLSearchParams(window.location.search).get("survey");
    loadAll(linked || undefined);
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
        setMeetingLink(null);
      }
      await loadAll(hasUnsavedEvidence ? undefined : record.id);
    } catch (err) {
      setBookError(err.message || "The survey could not be booked. Check the details and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleJoinSurvey(survey) {
    if (surveyBusy || !canRequestSurveyRoom(survey)) return;
    setJoining(true);
    setMeetingLink(null);
    setError("");
    try {
      // The authenticated Daily.co WebRTC room request still decides who can join.
      const response = await surveys.getMeetingAccess(survey.id);
      const { room_url, token, is_mock } = response.data ?? response;
      if (is_mock || !room_url || !token) {
        throw new Error("Live video is unavailable for this survey.");
      }
      const url = new URL(room_url);
      if (url.protocol !== "https:" || !url.hostname.endsWith(".daily.co") || url.username || url.password || url.port) {
        throw new Error("The video provider returned an invalid room address.");
      }
      url.searchParams.set("t", token);
      setMeetingLink({ surveyNumber: survey.survey_number, url: url.href });
    } catch (err) {
      setError(err.message || "Could not open the video consultation.");
    } finally {
      setJoining(false);
    }
  }


  function renderJoinAction(survey) {
    if (!canRequestSurveyRoom(survey, now)) {
      return <p className="text-ux-secondary text-orac-text-secondary">Video is unavailable for this survey.</p>;
    }
    return (
      <Button variant="primary" onClick={() => handleJoinSurvey(survey)} disabled={surveyBusy}>
        {joining ? "Checking access..." : "Join survey"}
      </Button>
    );
  }

  async function handleSaveNotes(event) {
    event.preventDefault();
    if (!selectedSurvey || !canEditNotes || surveyBusy) return;
    const markComplete = event.nativeEvent.submitter?.value === "complete";
    const wearDepth = notesForm.wear_depth_mm.trim() ? Number(notesForm.wear_depth_mm) : null;
    const observations = notesForm.wear_assessment_notes.trim();
    const specification = notesForm.recommended_lining_spec.trim();
    if (observations.length < 3 || (wearDepth !== null && (!Number.isFinite(wearDepth) || wearDepth < 0))) {
      setSuccessMsg("");
      setError("Enter survey notes and a valid measurement if one was taken.");
      return;
    }
    setSubmitting(true);
    setError("");
    setSuccessMsg("");
    try {
      const saved = await surveys.completeSurvey(selectedSurvey.id, {
        wear_assessment_notes: observations,
        wear_depth_mm: wearDepth,
        recommended_lining_spec: specification || null,
        mark_complete: markComplete
      });
      setSurveyList((records) => records.map((record) => record.id === saved.id ? saved : record));
      setEvidenceDraft(null);
      setSuccessMsg(markComplete ? "Notes saved and survey completed." : "Survey notes saved.");
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <PageLoadingSkeleton />;

  return (
    <div className="space-y-5">
      <PageHeaderBanner
        title="Virtual Surveys"
        subtitle={user?.role === "Client Viewer" ? "Review your appointments and join available calls." : "Book a remote equipment survey, join a video call, and record findings."}
        action={user?.role === "Client Viewer"
          ? <Link className="font-semibold text-orac-blue underline" to="/portal">Request a survey in the client portal</Link>
          : <Button variant="primary" disabled={surveyBusy} onClick={() => { setBookError(""); setBookModalOpen(true); }}>Book a survey</Button>}
      />

      {loadError && (
        <div className="space-y-3">
          <ErrorBanner message={loadError} />
          <Button onClick={() => loadAll()}>Retry loading surveys</Button>
        </div>
      )}
      {error && <ErrorBanner message={error} />}
      {successMsg && (
        <div role="status" className="rounded-lg border border-orac-success-border bg-orac-success-bg p-4 text-ux-body text-orac-success-text">
          {successMsg}
        </div>
      )}

      <TabNav tabs={TABS} activeId={activeTab} onChange={setActiveTab} label="Virtual survey sections" />

      {activeTab === "surveys" && (
        <div id="panel-surveys" role="tabpanel" aria-labelledby="tab-surveys" className="space-y-4">
          {!loadError && (
            <section aria-labelledby="next-survey-heading" className="rounded-xl border border-orac-border-default bg-orac-surface p-4 sm:p-5">
              <h2 id="next-survey-heading" className="text-ux-title font-semibold text-orac-text-primary">Next scheduled survey</h2>
              {nextSurvey ? (
                <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 break-words">
                    <p className="text-ux-body font-semibold text-orac-text-primary">{nextSurvey.client_name || nextSurvey.survey_number}</p>
                    <p className="mt-1 text-ux-secondary text-orac-text-secondary">{[nextSurvey.survey_number, nextSurvey.equipment_tag_name, nextSurvey.mine_site].filter(Boolean).join(" · ")}</p>
                    <p className="mt-2 text-ux-label text-orac-text-primary">{formatSurveyTime(nextSurvey.scheduled_at)} (Zimbabwe time)</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {renderJoinAction(nextSurvey)}
                    <Button onClick={(event) => openSurvey(nextSurvey.id, event.currentTarget)} disabled={surveyBusy}>View survey</Button>
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-ux-body text-orac-text-secondary">No upcoming surveys.</p>
              )}
            </section>
          )}

          <SectionTitle title="Survey schedule" />

          {!loadError && <DataTable
            rows={surveyList}
            columns={["Survey", "Client", "Equipment", "Site", "Scheduled (Zimbabwe time)", "Specialist", "Status", "Linked quotation", "Open"]}
            emptyText="No surveys on the schedule."
            renderRow={(row) => (
              <tr key={row.id}>
                <td>{row.survey_number || row.id}</td>
                <td>{row.client_name || "—"}</td>
                <td>{row.equipment_tag_name || "—"}</td>
                <td>{row.mine_site || "—"}</td>
                <td>{formatSurveyTime(row.scheduled_at) || "—"}</td>
                <td>{row.host_specialist_name || "—"}</td>
                <td>
                  <Badge variant={row.status === "COMPLETED" ? "success" : row.status === "SCHEDULED" ? "warning" : "default"}>
                    {row.status || "Unknown"}
                  </Badge>
                </td>
                <td>{row.linked_quote_id ? <Badge variant="info">Linked</Badge> : "—"}</td>
                <td><Button onClick={(event) => openSurvey(row.id, event.currentTarget)} disabled={surveyBusy} aria-label={"Open survey " + (row.survey_number || row.id)}>Open</Button></td>
              </tr>
            )}
          />}
        </div>
      )}

      {activeTab === "room" && (
        <div id="panel-room" role="tabpanel" aria-labelledby="tab-room" className="space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <SectionTitle title="Survey details" />
            {surveyList.length > 0 && (
              <Select
                value={selectedSurvey?.id || ""}
                onChange={(event) => openSurvey(event.target.value, event.currentTarget)}
                aria-label="Select survey"
                disabled={surveyBusy}
                className="min-w-0 sm:w-80"
              >
                {surveyList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.survey_number} &mdash; {s.client_name} ({s.equipment_tag_name})
                  </option>
                ))}
              </Select>
            )}
          </div>

          {selectedSurvey ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <section aria-label="Survey appointment" className="space-y-3 rounded-xl border border-orac-border-default bg-orac-surface p-4 sm:p-5">
                <h3 className="text-ux-title font-semibold text-orac-text-primary">{selectedSurvey.survey_number}</h3>
                <p className="text-ux-body text-orac-text-primary">{[selectedSurvey.client_name, selectedSurvey.equipment_tag_name, selectedSurvey.mine_site].filter(Boolean).join(" · ")}</p>
                <p className="text-ux-body text-orac-text-secondary">{formatSurveyTime(selectedSurvey.scheduled_at)} (Zimbabwe time)</p>
                <Badge variant={selectedSurvey.status === "COMPLETED" ? "success" : "default"}>{selectedSurvey.status || "Unknown"}</Badge>
                <div>{renderJoinAction(selectedSurvey)}</div>
                {canQuote && !legacyEstimate && selectedSurvey.status === "COMPLETED" && (
                  <div className="space-y-2 border-t border-orac-border-default pt-3">
                    <p className="text-ux-secondary text-orac-text-secondary">Use reviewed notes and approved rates to prepare a quotation.</p>
                    <Link to="/quotations" className="inline-flex min-h-11 items-center text-ux-label font-semibold text-orac-accent underline">
                      Open Quotations
                    </Link>
                  </div>
                )}
              </section>

              {user?.role !== "Client Viewer" && (
                <section aria-labelledby="survey-notes-heading" className="space-y-3 rounded-xl border border-orac-border-default bg-orac-surface p-4 sm:p-5">
                  <h3 id="survey-notes-heading" className="text-ux-title font-semibold text-orac-text-primary">Survey notes</h3>
                  {legacyEstimate && <p className="text-ux-body text-orac-text-secondary">This survey has an older estimate with unverified measurements. Enter only measurements you took or verified.</p>}
                  {canEditNotes ? (
                    <form onSubmit={handleSaveNotes} className="space-y-4">
                      <Field id="survey-observation-notes" label="Observations" required>
                        <Textarea id="survey-observation-notes" required minLength={3} rows={4} value={notesForm.wear_assessment_notes}
                          onChange={(event) => updateEvidence({ notes: { ...notesForm, wear_assessment_notes: event.target.value } })} />
                      </Field>
                      <Field id="survey-wear-depth" label="Measured wear depth (mm)" hint="Leave blank if you did not take a measurement.">
                        <Input id="survey-wear-depth" type="number" step="any" min="0" value={notesForm.wear_depth_mm}
                          onChange={(event) => updateEvidence({ notes: { ...notesForm, wear_depth_mm: event.target.value } })} />
                      </Field>
                      <Field id="survey-lining-spec" label="Recommended lining specification">
                        <Input id="survey-lining-spec" value={notesForm.recommended_lining_spec}
                          onChange={(event) => updateEvidence({ notes: { ...notesForm, recommended_lining_spec: event.target.value } })} />
                      </Field>
                      <div className="flex flex-wrap gap-2">
                        <Button type="submit" variant="primary" disabled={surveyBusy}>Save notes</Button>
                        {selectedSurvey.status !== "COMPLETED" && (
                          <Button type="submit" name="survey-action" value="complete" disabled={surveyBusy}>Save and complete survey</Button>
                        )}
                      </div>
                    </form>
                  ) : (
                    <p className="whitespace-pre-wrap text-ux-body text-orac-text-secondary">{savedNotes.wear_assessment_notes || "No notes were recorded."}</p>
                  )}
                  {selectedSurvey.ai_minutes_transcript && (
                    <details className="border-t border-orac-border-default pt-3 text-ux-body text-orac-text-secondary">
                      <summary className="cursor-pointer font-semibold">Previously saved transcript</summary>
                      <p className="mt-2 whitespace-pre-wrap break-words">{selectedSurvey.ai_minutes_transcript}</p>
                    </details>
                  )}
                </section>
              )}
            </div>
          ) : (
            <p className="text-ux-body text-orac-text-secondary">No survey selected.</p>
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
                  disabled={optionsState !== "ready"}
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

      {meetingLink && (
        <Modal isOpen title="Join private consultation" onClose={() => setMeetingLink(null)}>
          <div className="space-y-4">
            <p>Open Daily to check your camera and microphone before joining {meetingLink.surveyNumber || "the survey"}.</p>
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
