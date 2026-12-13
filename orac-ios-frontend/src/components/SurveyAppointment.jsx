import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { request } from "../api/client.js";
import Button from "./ui/Button.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";

const when = value => new Date(value).toLocaleString("en-GB", { timeZone: "Africa/Harare", dateStyle: "medium", timeStyle: "short" });
const local = value => new Date(Date.parse(value) + 7200000).toISOString().slice(0, 16);
const status = { PENDING: "Awaiting confirmation", SCHEDULED: "Confirmed", CANCELLED: "Cancelled", DECLINED: "Declined", COMPLETED: "Completed" };

function SurveyLink({ survey }) {
  return <Link className="font-semibold text-orac-blue underline" to={"/surveys?survey=" + encodeURIComponent(survey.id)}>View survey</Link>;
}

export function SurveyAssignmentList() {
  const [items, setItems] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    request("/surveys/assignments").then(rows => { if (active) setItems(rows); })
      .catch(err => { if (active && err.status !== 403) setError(err.message); });
    return () => { active = false; };
  }, []);
  if (error) return <p role="alert">Survey assignments unavailable. {error}</p>;
  if (!items.length) return null;
  return <section className="rounded-lg border border-orac-border p-3 space-y-2">
    <h3 className="font-semibold">My technical surveys</h3>
    {items.map(item => <div key={item.id} className="flex flex-wrap justify-between gap-2">
      <span>{item.survey_number} · {when(item.scheduled_at)} CAT</span><SurveyLink survey={item} />
    </div>)}
  </section>;
}

export function Appointment({ item, reload }) {
  const { survey } = item;
  const [people, setPeople] = useState(null);
  const [specialist, setSpecialist] = useState(survey.host_specialist_id || "");
  const [time, setTime] = useState(local(survey.scheduled_at || survey.requested_at));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cancel, setCancel] = useState(false);
  const root = "/surveys/requests/" + encodeURIComponent(item.id);
  async function run(action) {
    setBusy(true);
    setError("");
    try {
      if (action === "choose") {
        setPeople(await request(root + "/specialists"));
        return;
      }
      await request(root + "/appointment", {
        method: "POST", body: JSON.stringify({
          revision: survey.revision || 0, action,
          ...(action === "schedule" ? { host_specialist_id: specialist, scheduled_at: time } : {})
        })
      });
      await reload();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const canChange = reload && ["Accepted", "Converted_To_Lead"].includes(item.status)
    && ["PENDING", "SCHEDULED"].includes(survey.status);
  return <section className="my-2 rounded-lg border border-orac-border bg-orac-surface-muted p-3 space-y-2 text-ux-body">
    <p><strong>Technical survey · {status[survey.status] || survey.status}</strong></p>
    <p>{survey.scheduled_at ? "Appointment" : "Requested time"} · {when(survey.scheduled_at || survey.requested_at)} CAT
      {survey.host_specialist_name && " · " + survey.host_specialist_name}</p>
    {survey.id && survey.status !== "CANCELLED" && <SurveyLink survey={survey} />}
    {canChange && <div className="flex flex-wrap gap-2 items-end">
      {!people ? <Button size="sm" disabled={busy} onClick={() => run("choose")}>{survey.id ? "Change booking" : "Schedule survey"}</Button> :
        <>
          <label>Specialist<Select value={specialist} onChange={e => setSpecialist(e.target.value)}>
            <option value="">Choose specialist</option>
            {people.map(person => <option key={person.id} value={person.id}>{person.name} · {person.role}</option>)}
          </Select></label>
          <label>Start in Zimbabwe<Input type="datetime-local" value={time} onChange={e => setTime(e.target.value)} /></label>
          <Button size="sm" disabled={busy || !time || !people.some(person => person.id === specialist)}
            onClick={() => run("schedule")}>Confirm booking</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setPeople(null)}>Back</Button>
        </>}
      {survey.id && (cancel ? <>
        <Button variant="danger" size="sm" disabled={busy} onClick={() => run("cancel")}>Confirm cancellation</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setCancel(false)}>Keep booking</Button>
      </> : <Button variant="outline" size="sm" disabled={busy} onClick={() => setCancel(true)}>Cancel booking</Button>)}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
