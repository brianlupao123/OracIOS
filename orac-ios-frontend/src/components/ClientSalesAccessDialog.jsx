import React, { useEffect, useMemo, useState } from "react";
import { admin } from "../api/client.js";
import Modal from "./Modal.jsx";
import Button from "./ui/Button.jsx";
import Badge from "./ui/Badge.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import Textarea from "./ui/Textarea.jsx";
import Notice from "./ui/Notice.jsx";
import ErrorSummary from "./ui/ErrorSummary.jsx";
import {
  NO_SALESPERSON_CHOICE, NO_SALESPERSON_EFFECT, NO_SALESPERSON_TEXT, REASON_MIN_LENGTH, SALES_ACCESS_FIELDS, SALES_ACCESS_FIELD_IDS,
  activeSalesPeople, buildSalesAccessPayload, clearsSalesperson, describeSalesAccess, initialSalesAccessForm, peopleById,
  salesAccessServerProblem, salesPersonName, teamWithoutOwner, validateSalesAccessForm
} from "../clientSalesAccessModel.js";

const withoutField = (problems, field) => problems.filter((p) => p.field !== field);

// One cell of the Client Directory: who looks after this client.
export function SalesAccessCell({ client, people }) {
  const byId = useMemo(() => peopleById(people), [people]);
  const access = describeSalesAccess(client, byId);
  if (!access.assigned) {
    return (
      <div className="min-w-[11rem]">
        <Badge tone="warning" size="sm" className="whitespace-nowrap">{NO_SALESPERSON_TEXT}</Badge>
        <div className="mt-1 text-ux-caption text-orac-text-muted">{NO_SALESPERSON_EFFECT}</div>
      </div>
    );
  }
  return (
    <div className="min-w-[11rem]">
      {access.main ? (
        <div className="text-ux-body font-medium text-orac-text-primary">
          {access.main.name}
          {access.main.inactive && <span className="ml-2"><Badge tone="warning" size="sm" className="whitespace-nowrap">Account disabled</Badge></span>}
        </div>
      ) : (
        <Badge tone="warning" size="sm" className="whitespace-nowrap">No main salesperson</Badge>
      )}
      {access.team.length > 0 && (
        <div className="mt-0.5 text-ux-caption text-orac-text-muted">
          Team: {access.team.map((p) => `${p.name}${p.inactive ? " (account disabled)" : ""}`).join(", ")}
        </div>
      )}
    </div>
  );
}

// Choose the main salesperson and sales team for one client. Saves through the existing
// POST /admin/commercial-ownership/assign route, which repeats every check made here.
export default function ClientSalesAccessDialog({ isOpen, client, people = [], canAddUsers = false, onClose, onSaved, save = admin.assignClientSalesAccess }) {
  const [form, setForm] = useState({ ownerId: "", teamIds: [], reason: "", notes: [] });
  const [problems, setProblems] = useState([]);
  const [serverError, setServerError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen || !client) return;
    setForm(initialSalesAccessForm(client, people));
    setProblems([]);
    setServerError("");
    setBusy(false);
  }, [isOpen, client?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => peopleById(people), [people]);
  const active = useMemo(() => activeSalesPeople(people), [people]);
  const teamChoices = active.filter((person) => person.id !== form.ownerId);
  const current = describeSalesAccess(client, byId);
  const ids = SALES_ACCESS_FIELD_IDS;
  const problemFor = (field) => problems.find((p) => p.field === field)?.message;
  const clientName = client?.name || "this client";
  const clearing = clearsSalesperson(form);

  function chooseOwner(ownerId) {
    setForm((prev) => ({ ...prev, ownerId, teamIds: teamWithoutOwner(prev.teamIds, ownerId) }));
    setProblems((prev) => withoutField(withoutField(prev, SALES_ACCESS_FIELDS.owner), SALES_ACCESS_FIELDS.team));
  }

  function toggleTeamMember(id, checked) {
    setForm((prev) => ({ ...prev, teamIds: checked ? teamWithoutOwner([...prev.teamIds, id], prev.ownerId) : prev.teamIds.filter((t) => t !== id) }));
    setProblems((prev) => withoutField(prev, SALES_ACCESS_FIELDS.team));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setServerError("");
    const found = validateSalesAccessForm(form, people);
    setProblems(found);
    if (found.length || !client) return;
    setBusy(true);
    try {
      const updated = await save(buildSalesAccessPayload(client.id, form));
      onSaved?.(updated);
    } catch (err) {
      // The dialog stays open with every choice kept; the reason is shown in its summary.
      const problem = salesAccessServerProblem(err?.message);
      if (problem.field) setProblems([{ field: problem.field, message: problem.message }]);
      else setServerError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Sales access: ${clientName}`} isOpen={isOpen} onClose={onClose} size="lg">
      <form noValidate onSubmit={handleSubmit} className="space-y-4">
        <ErrorSummary problems={problems} fieldIds={ids} serverError={serverError} />

        <p className="text-ux-body text-orac-text-secondary">
          Sales staff only see the clients they look after, together with those clients' quotes, orders,
          invoices, job cards and timesheets. Choose who looks after {clientName}. Other office roles are not affected.
        </p>

        <div className="rounded-lg border border-orac-border-default bg-orac-surface-muted p-3">
          <p className="text-ux-label font-semibold text-orac-text-primary">Who looks after it now</p>
          <p className="mt-1 text-ux-body text-orac-text-secondary">{current.summary}</p>
        </div>

        {form.notes.length > 0 && (
          <Notice variant="warning" title="Please check">
            <ul className="list-disc space-y-0.5 pl-5">
              {form.notes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          </Notice>
        )}

        {active.length === 0 ? (
          <Notice variant="warning" title="There are no active Sales users">
            {canAddUsers
              ? "Add one under User management first, with the role Sales. Then come back here."
              : "Ask an Admin to add a user with the role Sales first. Then come back here."}
          </Notice>
        ) : (
          <>
            <Field id={ids.owner} label="Main salesperson" required summary error={problemFor(SALES_ACCESS_FIELDS.owner)}
              hint="This person looks after the client. Only active Sales users are listed.">
              <Select id={ids.owner} value={form.ownerId} onChange={(event) => chooseOwner(event.target.value)}>
                <option value="">Choose a salesperson…</option>
                {active.map((person) => (
                  <option key={person.id} value={person.id}>
                    {salesPersonName(person)}{person.name && person.email ? ` (${person.email})` : ""}
                  </option>
                ))}
                {/* Only when there is someone to take off: a client with nobody is already in this state. */}
                {current.assigned && <option value={NO_SALESPERSON_CHOICE}>No salesperson</option>}
              </Select>
            </Field>

            {clearing ? (
              <Notice variant="warning" title={`No Sales user will see ${clientName}`}>
                <p>
                  Saving takes off the main salesperson and everyone in the sales team. You can choose someone again at any time.
                  Sales users keep seeing quotes that are in their own name, with the orders, invoices and job cards that belong to them.
                </p>
              </Notice>
            ) : (
            <fieldset id={ids.team} tabIndex={-1} aria-describedby={`${ids.team}-hint`} className="space-y-2 focus:outline-none">
              <legend data-ux="label" className="block text-ux-label text-orac-text-primary">
                Sales team <span className="ml-1 font-medium text-orac-text-muted">(optional)</span>
              </legend>
              <p id={`${ids.team}-hint`} className="text-ux-secondary text-orac-text-muted">
                These people can also see and work on this client. The main salesperson is not listed here.
              </p>
              {teamChoices.length === 0 ? (
                <p className="text-ux-body text-orac-text-secondary">There are no other active Sales users.</p>
              ) : (
                <div className="space-y-2">
                  {teamChoices.map((person) => {
                    const boxId = `${ids.team}-${person.id}`;
                    return (
                      <label key={person.id} htmlFor={boxId} className="flex items-center gap-2 text-ux-body text-orac-text-primary">
                        <Input id={boxId} type="checkbox" className="!w-5 !min-h-5 !p-0"
                          checked={form.teamIds.includes(person.id)}
                          onChange={(event) => toggleTeamMember(person.id, event.target.checked)} />
                        <span>{salesPersonName(person)}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              {problemFor(SALES_ACCESS_FIELDS.team) && (
                <p className="text-ux-secondary font-semibold text-orac-danger-text">{problemFor(SALES_ACCESS_FIELDS.team)}</p>
              )}
            </fieldset>
            )}

            <Field id={ids.reason} label="Reason for this change" required summary error={problemFor(SALES_ACCESS_FIELDS.reason)}
              hint={`Kept in the audit log. At least ${REASON_MIN_LENGTH} characters, for example "Sales 2 takes over this client from January."`}>
              <Textarea id={ids.reason} rows={2} value={form.reason}
                onChange={(event) => { const reason = event.target.value; setForm((prev) => ({ ...prev, reason })); setProblems((prev) => withoutField(prev, SALES_ACCESS_FIELDS.reason)); }} />
            </Field>
          </>
        )}

        <div className="pt-2 flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>{active.length === 0 ? "Close" : "Cancel"}</Button>
          {active.length > 0 && (
            <Button type="submit" variant="primary" disabled={busy}>{busy ? "Saving…" : "Save sales access"}</Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
