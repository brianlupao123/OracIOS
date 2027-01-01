import { officeApi } from "../features/office-directory/client.js";
import OfficeSelect from "../features/office-directory/OfficeSelect.jsx";
import React, { useEffect, useRef, useState } from "react";
import { PageEmptyState } from "./PageStates.jsx";
import { ICONS } from "./icons.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Notice from "./ui/Notice.jsx";
import Select from "./ui/Select.jsx";
import SelectOrOther from "./ui/SelectOrOther.jsx";
import Textarea from "./ui/Textarea.jsx";
import {
  COORDINATION_ONLY_NOTICE, EMPTY_INTERNAL_REQUEST_FORM, EMPTY_TECHNICIAN_DETAILS, INTERNAL_REQUEST_FIELD_IDS,
  buildInternalRequestPayload, findOption, relatedTypeChoices, validateInternalRequestFields, withoutProblems
} from "../internalWorkRequestModel.js";

const legendClass = "px-1 text-ux-label font-semibold text-orac-text-primary";
const groupClass = "space-y-4 rounded-lg border border-orac-border-default p-3.5";

// New-request form. Every choice (types, recipients, priorities, related-record
// kinds, length limits) comes from GET /internal-work-requests/options. The
// server re-validates the pairing, the related record and the limits.
// Problems are listed in a summary that takes focus and links to each field;
// the typed values stay in place after a refusal so nothing has to be re-entered.
export default function InternalRequestForm({ options, requesterRole, onCreate }) {
  const [form, setForm] = useState({ ...EMPTY_INTERNAL_REQUEST_FORM, technician: { ...EMPTY_TECHNICIAN_DETAILS } });
  const [submitting, setSubmitting] = useState(false);
  const [problems, setProblems] = useState([]);
  const [serverError, setServerError] = useState("");
  const [notice, setNotice] = useState("");
  const summaryRef = useRef(null);

  const option = findOption(options, form.request_type);
  const setOfficeId = value => setForm(prev => ({...prev, office_id:value}));
  const recipient = option?.recipients?.length === 1 ? option.recipients[0] : form.recipient_role;
  useEffect(() => setOfficeId(""), [recipient, form.request_type]);
  const choices = relatedTypeChoices(option, requesterRole);
  const registration = option?.technician_registration || null;
  const { limits } = options;

  useEffect(() => { if (problems.length || serverError) summaryRef.current?.focus(); }, [problems, serverError]);

  const errorFor = (field) => problems.find((item) => item.field === field)?.message || "";
  const clearProblem = (field) => setProblems((current) => withoutProblems(current, field));
  const update = (key, field = key) => (event) => { const value = event.target.value; setForm((current) => ({ ...current, [key]: value })); clearProblem(field); };
  const updateDetail = (key) => (event) => { const value = event.target.value; setForm((current) => ({ ...current, technician: { ...current.technician, [key]: value } })); clearProblem(key); };

  function chooseType(event) {
    const next = findOption(options, event.target.value);
    const nextChoices = relatedTypeChoices(next, requesterRole);
    setForm((current) => ({
      ...current,
      request_type: event.target.value,
      recipient_role: "",
      technician: { ...EMPTY_TECHNICIAN_DETAILS },
      related_entity_type: next?.related_required && nextChoices.length === 1 ? nextChoices[0].type : "",
      related_entity_id: ""
    }));
    setProblems([]);
    setServerError("");
  }

  // Changing the record type clears the ID, which belonged to the old type.
  function chooseRelatedType(event) {
    setForm((current) => ({ ...current, related_entity_type: event.target.value, related_entity_id: "" }));
    setProblems((current) => withoutProblems(current, "related_type", "related_id"));
  }

  async function submit(event) {
    event.preventDefault();
    setNotice("");
    setServerError("");
    const found = validateInternalRequestFields(form, option, limits, requesterRole);
    setProblems(found);
    if (found.length) return;
    setSubmitting(true);
    try {
      await onCreate(buildInternalRequestPayload(form, option));
      setForm({ ...EMPTY_INTERNAL_REQUEST_FORM, technician: { ...EMPTY_TECHNICIAN_DETAILS } });
      setNotice("Your request was sent. Follow its progress under My Requests.");
    } catch (err) {
      setServerError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (options.types.length === 0) {
    return (
      <div className="rounded-lg border border-orac-border-default bg-orac-surface shadow-sm">
        <PageEmptyState iconPath={ICONS.clipboard} title="No request types available" subtitle="There are no internal request types you can raise." />
      </div>
    );
  }

  const ids = INTERNAL_REQUEST_FIELD_IDS;
  return (
    <form onSubmit={submit} noValidate aria-labelledby="internal-request-form-heading" data-evidence="internal-request-form" className="rounded-lg border border-orac-border-default bg-orac-surface p-5 shadow-sm">
      <h2 id="internal-request-form-heading" className="mb-4 text-ux-label font-semibold text-orac-text-primary">New internal request</h2>
      <div className="space-y-4">
        {(problems.length > 0 || serverError) && (
          <div ref={summaryRef} tabIndex={-1} role="alert" aria-labelledby="iwr-error-title" data-evidence="internal-request-errors" className="rounded-lg border-2 border-orac-danger-text p-3">
            <h3 id="iwr-error-title" className="text-ux-label font-semibold text-orac-danger-text">There is a problem</h3>
            {serverError && <p className="mt-1 text-ux-body text-orac-text-primary">{serverError}</p>}
            {problems.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-ux-body">
                {problems.map((item) => (
                  <li key={item.field}>
                    <a href={`#${ids[item.field]}`} className="underline" onClick={(event) => { event.preventDefault(); document.getElementById(ids[item.field])?.focus(); }}>{item.message}</a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <Field id={ids.request_type} label="Request type" required error={errorFor("request_type")}>
          <Select id={ids.request_type} value={form.request_type} onChange={chooseType}>
            <option value="">Choose a type</option>
            {options.types.map((entry) => <option key={entry.request_type} value={entry.request_type}>{entry.label}</option>)}
          </Select>
        </Field>

        {option && (
          <>
            {option.recipients.length === 1 ? (
              <div className="space-y-1.5">
                <p data-ux="label" className="text-ux-label text-orac-text-primary">Send to</p>
                <p className="rounded-lg border border-orac-border-default bg-orac-surface-subtle px-3 py-2 text-ux-body text-orac-text-primary">{option.recipients[0]}</p>
              </div>
            ) : (
              <Field id={ids.recipient} label="Send to" required error={errorFor("recipient")}>
                <Select id={ids.recipient} value={form.recipient_role} onChange={update("recipient_role", "recipient")}>
                  <option value="">Choose who receives it</option>
                  {option.recipients.map((role) => <option key={role} value={role}>{role}</option>)}
                </Select>
              </Field>
            )}

            {recipient && <OfficeSelect api={officeApi} recipientRole={recipient} value={form.office_id || ""} onChange={setOfficeId} />}
            <Field id="iwr-priority" label="Priority">
              <Select id="iwr-priority" value={form.priority} onChange={update("priority")}>
                <option value="">Default priority</option>
                {options.priorities.map((priority) => <option key={priority} value={priority}>{priority}</option>)}
              </Select>
            </Field>

            {registration ? (
              <fieldset className={groupClass} data-evidence="technician-details">
                <legend className={legendClass}>New technician details</legend>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id={ids.first_name} label="First name" required error={errorFor("first_name")}>
                    <Input id={ids.first_name} type="text" autoComplete="off" value={form.technician.first_name} onChange={updateDetail("first_name")} maxLength={registration.limits.name} />
                  </Field>
                  <Field id={ids.last_name} label="Last name" required error={errorFor("last_name")}>
                    <Input id={ids.last_name} type="text" autoComplete="off" value={form.technician.last_name} onChange={updateDetail("last_name")} maxLength={registration.limits.name} />
                  </Field>
                </div>
                <Field id={ids.national_id} label="National ID" required error={errorFor("national_id")} hint="Used to make sure the same person is not registered twice. It is shown only to you and the person who approves the request">
                  <Input id={ids.national_id} type="text" autoComplete="off" value={form.technician.national_id} onChange={updateDetail("national_id")} maxLength={registration.limits.nationalId} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field id={ids.trade} label="Trade" required error={errorFor("trade")}>
                    <SelectOrOther id={ids.trade} ariaLabel="Trade" value={form.technician.trade} options={registration.trades} placeholder="Choose a trade" maxLength={registration.limits.trade} onChange={(value) => updateDetail("trade")({ target: { value } })} />
                  </Field>
                  <Field id={ids.worker_type} label="Worker type" required error={errorFor("worker_type")}>
                    <Select id={ids.worker_type} value={form.technician.worker_type} onChange={updateDetail("worker_type")}>
                      <option value="">Choose a type</option>
                      {registration.worker_types.map((kind) => <option key={kind} value={kind}>{kind.charAt(0).toUpperCase() + kind.slice(1)}</option>)}
                    </Select>
                  </Field>
                </div>
                <Field id={ids.phone_number} label="Phone number" required error={errorFor("phone_number")}>
                  <Input id={ids.phone_number} type="tel" autoComplete="off" value={form.technician.phone_number} onChange={updateDetail("phone_number")} maxLength={registration.limits.phone} />
                </Field>
              </fieldset>
            ) : (
              <>
                <Field id={ids.subject} label="Subject" required error={errorFor("subject")}>
                  <Input id={ids.subject} type="text" value={form.subject} onChange={update("subject")} maxLength={limits.subject} />
                </Field>

                <Field id={ids.description} label="What do you need?" required error={errorFor("description")} hint={`${form.description.length} of ${limits.description} characters`}>
                  <Textarea id={ids.description} rows={4} value={form.description} onChange={update("description")} maxLength={limits.description} />
                </Field>

                {choices.length > 0 && (
                  <fieldset className={groupClass}>
                    <legend className={legendClass}>Related record</legend>
                    <Field id={ids.related_type} label="Record type" required={option.related_required} error={errorFor("related_type")}>
                      <Select id={ids.related_type} value={form.related_entity_type} onChange={chooseRelatedType}>
                        <option value="">{option.related_required ? "Choose a record type" : "None"}</option>
                        {choices.map((item) => <option key={item.type} value={item.type}>{item.label}</option>)}
                      </Select>
                    </Field>
                    {form.related_entity_type && (
                      <Field id={ids.related_id} label="Record ID" required error={errorFor("related_id")} hint="The server checks that you are allowed to use this record">
                        <Input id={ids.related_id} type="text" value={form.related_entity_id} onChange={update("related_entity_id", "related_id")} maxLength={limits.relatedId} />
                      </Field>
                    )}
                  </fieldset>
                )}
                {option.related_required && choices.length === 0 && (
                  <Notice variant="warning" role="status">This request type needs a related record, but no record type is available to you.</Notice>
                )}
              </>
            )}
          </>
        )}

        <p className="text-ux-secondary text-orac-text-muted" data-evidence="coordination-notice-form">{COORDINATION_ONLY_NOTICE}</p>
        {notice && <Notice variant="success" role="status">{notice}</Notice>}
        <Button type="submit" className="w-full" disabled={submitting || !option}>
          {submitting ? "Sending..." : "Send request"}
        </Button>
      </div>
    </form>
  );
}
