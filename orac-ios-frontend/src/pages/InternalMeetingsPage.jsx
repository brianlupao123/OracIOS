import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { internalMeetings } from "../api/client.js";
import { canAccessRoute } from "../accessPolicy.js";
import PageHeaderBanner from "../components/PageHeaderBanner.jsx";
import { ErrorBanner, PageLoadingSkeleton } from "../components/PageStates.jsx";
import Modal from "../components/Modal.jsx";
import Button from "../components/ui/Button.jsx";
import Field from "../components/ui/Field.jsx";
import Input from "../components/ui/Input.jsx";
import Select from "../components/ui/Select.jsx";

const meetingTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Harare", dateStyle: "medium", timeStyle: "short"
});

function freshForm() {
  return { title: "", type: "staff", scheduled_at: "", duration_minutes: "60", attendee_ids: [], request_id: crypto.randomUUID() };
}

export default function InternalMeetingsPage({ user }) {
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(null);
  const [options, setOptions] = useState(null);
  const [optionError, setOptionError] = useState("");
  const [formError, setFormError] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [room, setRoom] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [history, setHistory] = useState(false);
  const [now, setNow] = useState(Date.now);

  async function load() {
    setLoading(true);
    setLoadError("");
    try {
      setRecords(await internalMeetings.list());
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

  async function loadAttendees() {
    setOptions(null);
    setOptionError("");
    try {
      setOptions(await internalMeetings.attendees());
    } catch (err) {
      setOptionError(err.message);
    }
  }

  function openForm() {
    setForm(freshForm());
    setFormError("");
    setActionError("");
    setSearch("");
    loadAttendees();
  }

  function updateForm(field, value) {
    setForm((previous) => ({ ...previous, [field]: value }));
  }

  function updateRecord(record) {
    setRecords((previous) => [...previous.filter(({ id }) => id !== record.id), record]);
  }

  async function book(event) {
    event.preventDefault();
    if (busy) return;
    setFormError("");
    setBusy("booking");
    try {
      const record = await internalMeetings.book({ ...form, duration_minutes: Number(form.duration_minutes) });
      updateRecord(record);
      setHistory(false);
      setForm(null);
      setNotice(record.video_available ? "Meeting booked. Invited staff can find it under Internal Meetings." : "Meeting booked. Live video is unavailable in this environment.");
    } catch (err) {
      setFormError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function join(meeting) {
    if (busy) return;
    setBusy(meeting.id);
    setActionError("");
    try {
      const { room_url, token } = await internalMeetings.room(meeting.id);
      const url = new URL(room_url);
      if (url.protocol !== "https:" || !url.hostname.endsWith(".daily.co") || url.username || url.password || url.port || !token) {
        throw new Error("The meeting returned an invalid video address.");
      }
      url.searchParams.set("t", token);
      setRoom({ title: meeting.title, url: url.href });
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function cancel() {
    if (busy) return;
    setBusy(cancelTarget.id);
    setActionError("");
    try {
      updateRecord(await internalMeetings.cancel(cancelTarget.id));
      setNotice("Meeting cancelled.");
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusy("");
      setCancelTarget(null);
    }
  }

  const forthcoming = (meeting) => meeting.status === "scheduled" && Date.parse(meeting.ends_at) > now;
  const listed = records.filter((meeting) => history ? !forthcoming(meeting) : forthcoming(meeting))
    .sort((a, b) => (history ? -1 : 1) * a.scheduled_at.localeCompare(b.scheduled_at));
  const visibleOptions = options?.filter(({ name }) => String(name || "").toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="space-y-4">
      <PageHeaderBanner title="Internal Meetings" subtitle="Book private staff meetings and find meetings you’ve been invited to."
        action={<Button variant="primary" onClick={openForm}>Book a meeting</Button>} />

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Meeting views">
        <Button variant={!history ? "primary" : "secondary"} aria-pressed={!history} onClick={() => setHistory(false)}>Upcoming</Button>
        <Button variant={history ? "primary" : "secondary"} aria-pressed={history} onClick={() => setHistory(true)}>Past and cancelled</Button>
        {canAccessRoute(user.role, "/surveys") && <Link to="/surveys" className="px-2 text-ux-label text-orac-accent underline">Virtual Surveys</Link>}
      </div>
      {actionError && <ErrorBanner message={actionError} />}
      {notice && <p role="status" className="text-ux-body text-orac-text-primary">{notice}</p>}

      {loading ? <PageLoadingSkeleton label="Loading meetings" /> : loadError ? (
        <div className="space-y-3">
          <ErrorBanner message={loadError} />
          <Button onClick={load}>Retry loading meetings</Button>
        </div>
      ) : listed.length === 0 ? (
        <p className="rounded-lg border border-orac-border-default bg-orac-surface p-4 text-ux-body text-orac-text-secondary">
          {history ? "No past or cancelled meetings." : "You have no upcoming meetings."}
        </p>
      ) : (
        <ul className="space-y-3">
          {listed.map((meeting) => {
            const start = Date.parse(meeting.scheduled_at);
            const canJoin = meeting.video_available && forthcoming(meeting) && start <= now;
            return (
              <li key={meeting.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-orac-border-default bg-orac-surface p-4">
                <div className="min-w-0 break-words">
                  <h2 className="text-ux-title font-semibold text-orac-text-primary">{meeting.title}</h2>
                  <p className="text-ux-secondary text-orac-text-secondary">{meeting.type === "leadership" ? "Leadership meeting" : "Staff meeting"} · {meeting.status === "cancelled" ? "Cancelled" : meetingTime.format(start) + " (Zimbabwe time)"}</p>
                  <p className="mt-1 text-ux-secondary text-orac-text-secondary">Organizer {meeting.organizer.name} · {meeting.duration_minutes} min</p>
                  <p className="mt-1 text-ux-secondary text-orac-text-secondary">Invited {meeting.attendees.map(({ name }) => name).join(", ")}</p>
                  {!history && !meeting.video_available && <p className="mt-1 text-ux-secondary text-orac-text-secondary">Live video is unavailable in this environment.</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {canJoin && <Button variant="primary" onClick={() => join(meeting)} disabled={Boolean(busy)}>Join meeting</Button>}
                  {!history && meeting.video_available && start > now && <span className="text-ux-secondary text-orac-text-secondary">Video opens at the start time.</span>}
                  {!history && meeting.can_manage && start > now && <Button onClick={() => setCancelTarget(meeting)} disabled={Boolean(busy)}>Cancel meeting</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {form && <Modal isOpen title="Book a meeting" onClose={() => { if (!busy) setForm(null); }}>
        <form className="space-y-4" onSubmit={book}>
          {formError && <ErrorBanner message={formError} />}
          <Field id="meeting-title" label="Meeting title" required>
            <Input id="meeting-title" value={form.title} onChange={(e) => updateForm("title", e.target.value)} maxLength={120} required />
          </Field>
          {user.role === "Management" && (
            <Field id="meeting-type" label="Meeting type">
              <Select id="meeting-type" value={form.type} onChange={(e) => updateForm("type", e.target.value)}>
                <option value="staff">Staff meeting</option>
                <option value="leadership">Leadership meeting</option>
              </Select>
            </Field>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="meeting-start" label="Date and time (Zimbabwe)" required>
              <Input id="meeting-start" type="datetime-local" value={form.scheduled_at} onChange={(e) => updateForm("scheduled_at", e.target.value)} required />
            </Field>
            <Field id="meeting-duration" label="Duration (minutes)" required>
              <Input id="meeting-duration" type="number" min={15} max={240} value={form.duration_minutes} onChange={(e) => updateForm("duration_minutes", e.target.value)} required />
            </Field>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-ux-label text-orac-text-primary">Attendees ({form.attendee_ids.length} selected)</legend>
            {optionError ? (
              <div className="space-y-2">
                <ErrorBanner message={optionError} />
                <Button onClick={loadAttendees}>Retry loading staff</Button>
              </div>
            ) : options === null ? <p role="status" className="text-ux-body">Loading staff…</p> : (
              <>
                <Field id="meeting-staff-search" label="Find staff">
                  <Input id="meeting-staff-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
                </Field>
                <div className="max-h-48 overflow-y-auto rounded-lg border border-orac-border-default p-2">
                  {visibleOptions.length === 0 && <p className="text-ux-secondary text-orac-text-secondary">No staff match.</p>}
                  {visibleOptions.map(({ id, name }) => (
                    <label key={id} className="flex min-h-11 items-center gap-2 text-ux-body text-orac-text-primary">
                      <Input type="checkbox" className="!h-5 !min-h-0 !w-5 shrink-0 !p-0" checked={form.attendee_ids.includes(id)} onChange={(e) => {
                        updateForm("attendee_ids", e.target.checked ? [...form.attendee_ids, id] : form.attendee_ids.filter((item) => item !== id));
                      }} />
                      {name || id}
                    </label>
                  ))}
                </div>
              </>
            )}
          </fieldset>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" disabled={Boolean(busy)} onClick={() => setForm(null)}>Close</Button>
            <Button type="submit" variant="primary" disabled={!options || form.attendee_ids.length === 0} loading={busy === "booking"}>Book meeting</Button>
          </div>
        </form>
      </Modal>}

      {cancelTarget && <Modal isOpen title="Cancel this meeting?" onClose={() => { if (!busy) setCancelTarget(null); }}>
        <p className="text-ux-body text-orac-text-primary">{cancelTarget.title} will show as cancelled for all invited staff.</p>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button disabled={Boolean(busy)} onClick={() => setCancelTarget(null)}>Keep meeting</Button>
          <Button variant="danger" loading={Boolean(busy)} onClick={cancel}>Confirm cancellation</Button>
        </div>
      </Modal>}

      {room && <Modal isOpen title="Join private meeting" onClose={() => setRoom(null)}>
        <p className="text-ux-body text-orac-text-primary">{room.title}</p>
        <a className="mt-4 inline-flex min-h-11 items-center rounded-lg bg-orac-accent-strong px-4 font-semibold text-white"
          href={room.url} target="_blank" rel="noopener noreferrer">Open video meeting</a>
      </Modal>}
    </div>
  );
}
