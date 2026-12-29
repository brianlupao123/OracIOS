import { Link } from "react-router-dom";
import Input from "./ui/Input.jsx";
import { surveysEnabled } from "../surveyFlags.js";
import { Appointment } from "./SurveyAppointment.jsx";
import { request } from "../api/client.js";
import React, { useCallback, useEffect, useState } from "react";
import { serviceRequests } from "../api/client.js";
import DataTable from "./DataTable.jsx";
import { ICONS } from "./icons.jsx";
import { ErrorBanner, PageEmptyState } from "./PageStates.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Select from "./ui/Select.jsx";
import RequestedItemsEditor from "./RequestedItemsEditor.jsx";
import {
  EMPTY_SERVICE_REQUEST_FORM, SERVICE_REQUEST_LIMITS, SERVICE_REQUEST_URGENCY_OPTIONS,
  buildServiceRequestPayload, clientStatusLabel, requestedItemText, selectServiceRequestSite, statusTone, urgencyLabel, validateServiceRequestForm
} from "../serviceRequestModel.js";

// Client Viewer request form + the caller's own requests. The server derives the
// client and creator from the session and returns only this client's requests.
export default function ServiceRequestPanel() {
  const [technical, setTechnical] = useState(false);
  const [time, setTime] = useState("");
  const retry = React.useRef(null);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState({ ...EMPTY_SERVICE_REQUEST_FORM });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [locations, setLocations] = useState(null);
  const [locationsError, setLocationsError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      setItems(await serviceRequests.mine());
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function loadLocations() {
    setLocationsError("");
    try {
      const result = await serviceRequests.locations();
      if (!Array.isArray(result)) throw new Error("The location list is incomplete.");
      setLocations(result);
    } catch {
      setLocationsError("Saved sites and equipment could not be loaded.");
    }
  }

  useEffect(() => { loadLocations(); }, []);

  const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const selectedSite = locations?.find((site) => site.id === form.mine_site_id);
  const equipment = selectedSite?.equipment || [];

  async function submit(event) {
    event.preventDefault();
    setNotice("");
    const problem = validateServiceRequestForm(form);
    if (problem) { setFormError(problem); return; }
    setFormError("");
    setSubmitting(true);
    try {
      if (technical) {
        if (!form.mine_site_id || !form.equipment_tag_id || !time) throw new Error("Choose the site, equipment and preferred time.");
        // A survey is a visit. It has no items to price and always uses a saved site.
        const { requested_date, requested_items, other_location, ...details } = buildServiceRequestPayload(form);
        const body = { ...details, scheduled_at: time };
        const signature = JSON.stringify(body);
        if (retry.current?.signature !== signature) retry.current = { signature, id: crypto.randomUUID() };
        await request("/surveys/requests", { method: "POST", body: JSON.stringify({ ...body, request_id: retry.current.id }) });
        retry.current = null;
        setTime("");
        setTechnical(false);
      } else {
        await serviceRequests.create(buildServiceRequestPayload(form));
      }
      setForm({ ...EMPTY_SERVICE_REQUEST_FORM });
      setNotice(technical ? "Your survey request is awaiting confirmation. Check the appointment here." : "Your service request was submitted. Our team will review it and update the status here.");
      await load();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const fieldClass = "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-orac-blue focus:outline-none focus:ring-2 focus:ring-orac-blue/20";
  const labelClass = "mb-1 block text-xs font-medium uppercase tracking-wider text-gray-600";

  return (
    <section aria-labelledby="service-requests-heading" className="grid gap-6 lg:grid-cols-3">
      <form onSubmit={submit} className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm lg:col-span-1">
        <h2 id="service-requests-heading" className="mb-4 text-sm font-semibold text-orac-slate">Request a service</h2>
        <div className="space-y-4">
          <div>
            {surveysEnabled() && <label className="mb-4 block text-ux-body">
              <input type="checkbox" checked={technical} disabled={submitting}
                onChange={event => { setTechnical(event.target.checked); setForm({ ...form, requested_date: "" }); }} /> Technical survey
            </label>}
            <label htmlFor="sr-title" className={labelClass}>Title</label>
            <input id="sr-title" type="text" value={form.title} onChange={update("title")} maxLength={SERVICE_REQUEST_LIMITS.title} placeholder="e.g. Conveyor idler inspection" className={fieldClass} required />
          </div>
          <div>
            <label htmlFor="sr-need" className={labelClass}>What do you need?</label>
            <textarea id="sr-need" rows={4} value={form.service_need} onChange={update("service_need")} maxLength={SERVICE_REQUEST_LIMITS.serviceNeed} placeholder="Describe the work, the equipment and any site constraints." className={fieldClass} required />
          </div>
          {!technical && <RequestedItemsEditor items={form.requested_items} disabled={submitting} onChange={(items) => setForm((current) => ({ ...current, requested_items: items }))} />}
          {locationsError ? (
            <div className="space-y-2">
              <p role="status" className="text-ux-secondary text-orac-text-muted">{locationsError} You can describe the site or equipment in your request.</p>
              <Button type="button" variant="secondary" onClick={loadLocations}>Retry locations</Button>
            </div>
          ) : locations === null ? (
            <p role="status" className="text-ux-secondary text-orac-text-muted">Loading saved sites and equipment…</p>
          ) : locations.length === 0 ? (
            <p className="text-ux-secondary text-orac-text-muted">No sites are linked to your account. If relevant, describe the site and equipment above.</p>
          ) : (
            <>
              <Field id="sr-site" label={technical ? "Site (required)" : "Site (optional)"}>
                <Select id="sr-site" value={form.mine_site_id} disabled={submitting} onChange={(event) => {
                  const siteId = event.target.value;
                  setForm((current) => selectServiceRequestSite(current, siteId));
                }}>
                  <option value="">No site selected</option>
                  {locations.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
                </Select>
              </Field>
              {selectedSite && (
                <Field id="sr-equipment" label={technical ? "Equipment (required)" : "Equipment (optional)"}>
                  <Select id="sr-equipment" value={form.equipment_tag_id} onChange={update("equipment_tag_id")} disabled={submitting || equipment.length === 0}>
                    <option value="">{equipment.length ? "No equipment selected" : "No equipment linked to this site"}</option>
                    {equipment.map((tag) => <option key={tag.id} value={tag.id}>{tag.tag_code}</option>)}
                  </Select>
                </Field>
              )}
            </>
          )}
          {!technical && (
            <Field id="sr-other-location" label="Other site or equipment (optional)" hint="Use this if it is not in the lists above.">
              <Input id="sr-other-location" value={form.other_location} onChange={update("other_location")} maxLength={160} disabled={submitting} />
            </Field>
          )}
          <div>
            <label htmlFor="sr-urgency" className={labelClass}>Urgency</label>
            <select id="sr-urgency" value={form.urgency} onChange={update("urgency")} className={fieldClass}>
              {SERVICE_REQUEST_URGENCY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>
          <div>
            {technical ? <>
              <label htmlFor="sr-time" className={labelClass}>Preferred time in Zimbabwe</label>
              <Input id="sr-time" type="datetime-local" value={time} required onChange={event => setTime(event.target.value)} className={fieldClass} />
            </> : <>
            <label htmlFor="sr-date" className={labelClass}>Requested date (optional)</label>
            <Input id="sr-date" type="date" value={form.requested_date} onChange={update("requested_date")} className={fieldClass} />
            </>}
          </div>
          {formError && <ErrorBanner message={formError} />}
          {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-ux-body text-emerald-800">{notice}</p>}
          <button type="submit" disabled={submitting} className="w-full rounded-lg bg-orac-blue py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:brightness-105 disabled:opacity-50">
            {submitting ? "Submitting..." : "Submit request"}
          </button>
        </div>
      </form>

      <div className="lg:col-span-2">
        {surveysEnabled() && <Link to="/surveys" className="inline-block mb-2 font-semibold text-orac-blue underline">Survey schedule</Link>}
        {loading ? (
          <div className="py-12 text-center text-orac-text-muted">Loading your service requests...</div>
        ) : loadError ? (
          <div className="space-y-3">
            <ErrorBanner message={loadError} />
            <button type="button" onClick={load} className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-orac-slate hover:bg-gray-50">Try again</button>
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-lg border border-gray-200 bg-white shadow-sm">
            <PageEmptyState iconPath={ICONS.clipboard} title="No service requests yet" subtitle="Requests you submit will appear here with their current status." />
          </div>
        ) : (
          <DataTable
            title="Your Service Requests"
            columns={["Request", "Urgency", "Requested", "Status", "Submitted"]}
            rows={items}
            emptyText="No service requests yet."
            renderRow={(item) => (
              <tr key={item.id} className="transition-colors hover:bg-gray-50">
                <td className="px-4 py-2.5 font-medium text-orac-slate">
                  {item.title}
                  {surveysEnabled() && item.survey && <Appointment item={item} />}
                  {item.mine_site_name && <span className="block text-ux-secondary font-normal text-orac-text-muted">Site: {item.mine_site_name}</span>}
                  {item.equipment_tag_code && <span className="block text-ux-secondary font-normal text-orac-text-muted">Equipment: {item.equipment_tag_code}</span>}
                  {item.other_location && <span className="block text-ux-secondary font-normal text-orac-text-muted">Site or equipment: {item.other_location}</span>}
                  {(item.requested_items || []).map((wanted, index) => <span key={index} className="block text-ux-secondary font-normal text-orac-text-muted">{requestedItemText(wanted)}</span>)}
                </td>
                <td className="px-4 py-2.5 text-gray-600">{urgencyLabel(item.urgency)}</td>
                <td className="px-4 py-2.5 text-gray-500">{item.requested_date || "—"}</td>
                <td className="px-4 py-2.5"><span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusTone(item.status)}`}>{clientStatusLabel(item.status)}</span></td>
                <td className="px-4 py-2.5 text-gray-500">{item.created_at ? new Date(item.created_at).toLocaleDateString() : "—"}</td>
              </tr>
            )}
          />
        )}
      </div>
    </section>
  );
}
