import React, { useEffect, useRef, useState } from "react";
import { admin } from "../api/client.js";
import Modal from "./Modal.jsx";
import SearchableSelect from "./SearchableSelect.jsx";
import Button from "./ui/Button.jsx";
import Badge from "./ui/Badge.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";
import PasswordInput from "./ui/PasswordInput.jsx";
import Select from "./ui/Select.jsx";
import { ErrorBanner } from "./PageStates.jsx";
import { TECHNICIAN_TRADES } from "../constants/trades.js";
import { ZIM_BANKS } from "../constants/banks.js";
import { USER_FIELD_IDS, USER_ROLE_OPTIONS, buildUserPayload, isClientViewer, isTechnician, serverProblemField, validateUserForm } from "../adminUserFormModel.js";

// Create / edit a user account, grouped into Account, Role and access, Technician details, Payment and pay rates, Status.
// The server decides role, tenant and payment rules; this form only avoids sending what it would refuse.
export default function AdminUserFormModal({ isOpen, data, clients, onClose, onSaved }) {
  const isEdit = Boolean(data?.id);
  const [role, setRole] = useState("Technician");
  const [clientId, setClientId] = useState("");
  const [errors, setErrors] = useState([]);
  const [serverError, setServerError] = useState("");
  const [busy, setBusy] = useState(false);
  const summaryRef = useRef(null);
  const activeClients = (clients || []).filter((c) => c.is_active !== false);

  useEffect(() => {
    if (!isOpen) return;
    setRole(data?.role || "Technician");
    setClientId(data?.client_id || "");
    setErrors([]); setServerError(""); setBusy(false);
  }, [isOpen, data?.id]);

  useEffect(() => { if (errors.length || serverError) summaryRef.current?.focus(); }, [errors, serverError]);

  const err = (field) => errors.find((item) => item.field === field)?.message || "";
  // Changing the role clears what only belongs to another role (client link here; technician sections unmount).
  const changeRole = (event) => { setRole(event.target.value); if (!isClientViewer(event.target.value)) setClientId(""); };

  async function submit(event) {
    event.preventDefault();
    const entries = Object.fromEntries(new FormData(event.target).entries());
    const problems = validateUserForm({ ...entries, role, client_id: clientId }, { isEdit, clientIds: activeClients.map((c) => c.id) });
    setErrors(problems); setServerError("");
    if (problems.length) return;
    setBusy(true);
    try {
      const payload = buildUserPayload(entries, { role, clientId, isEdit, loadedFields: Object.keys(data || {}) });
      if (isEdit) await admin.updateUser(data.id, payload); else await admin.createUser(payload);
      onSaved?.();
    } catch (e) {
      // Staging e881a05 answers 409 for an email already used by another account: show it on the Email field.
      const field = serverProblemField(e.message);
      if (field) setErrors([{ field, message: e.message }]);
      else setServerError(e.message || "The user could not be saved. Try again.");
    } finally { setBusy(false); }
  }

  const tech = isTechnician(role);
  const legend = "px-1 text-ux-label font-semibold text-orac-text-primary";
  const group = "space-y-3 rounded-lg border border-orac-border-default p-3.5";
  return (
    <Modal title={isEdit ? "Edit User" : "Create New User"} isOpen={isOpen} onClose={onClose} nativeDialog>
      <form onSubmit={submit} noValidate className="space-y-4">
        {(errors.length > 0 || serverError) && (
          <div ref={summaryRef} tabIndex={-1} role="alert" aria-labelledby="user-error-title" className="rounded-lg border-2 border-orac-danger-text p-3">
            <h3 id="user-error-title" className="text-ux-label font-semibold text-orac-danger-text">There is a problem</h3>
            {serverError && <ErrorBanner message={serverError} />}
            <ul className="mt-1 list-disc pl-5 text-ux-body">
              {errors.map((item) => (
                <li key={item.field}><a href={`#${USER_FIELD_IDS[item.field]}`} className="underline" onClick={(e) => { e.preventDefault(); document.getElementById(USER_FIELD_IDS[item.field])?.focus(); }}>{item.message}</a></li>
              ))}
            </ul>
          </div>
        )}

        <fieldset className={group}>
          <legend className={legend}>Account</legend>
          <Field id="user-name" label="Full name" required error={err("name")}><Input id="user-name" name="name" autoComplete="off" defaultValue={data?.name || ""} /></Field>
          <Field id="user-email" label="Email address" required error={err("email")}><Input id="user-email" name="email" type="email" autoComplete="off" defaultValue={data?.email || ""} /></Field>
          <Field id="user-password" label={isEdit ? "New password (optional)" : "Temporary password"} required={!isEdit} error={err("password")} hint="At least 10 characters. Share it securely; the person can change it through the reset flow">
            <PasswordInput id="user-password" name="password" autoComplete="new-password" />
          </Field>
        </fieldset>

        <fieldset className={group}>
          <legend className={legend}>Role and access</legend>
          <Field id="user-role" label="System role" required hint="The role decides what this person can open">
            <Select id="user-role" value={role} onChange={changeRole}>
              {USER_ROLE_OPTIONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
          {isClientViewer(role) && (
            <Field id="user-client" label="Client" required error={err("client_id")} hint={activeClients.length ? "This person will see only this client's records" : "No active clients are available. Register the client first"}>
              <SearchableSelect id="user-client" ariaLabel="Client" options={activeClients.map((c) => ({ value: c.id, label: c.name }))} value={clientId} onChange={setClientId} placeholder="Select client..." unavailableLabel="Saved client (no longer available)" />
            </Field>
          )}
        </fieldset>

        {tech && (
          <fieldset className={group}>
            <legend className={legend}>Technician details</legend>
            <Field id="user-trade" label="Trade / specialty" hint="Pay rates are controlled by the Finance rate-book workflow; trade selection here does not change payroll rates.">
              <Select id="user-trade" name="trade" defaultValue={data?.trade || ""}>
                <option value="">Not assigned</option>
                {TECHNICIAN_TRADES.map((trade) => <option key={trade} value={trade}>{trade}</option>)}
              </Select>
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="user-national-id" label="National ID number" hint="Kept for payroll records only. Existing ID is not loaded into this form; leave blank to keep it unchanged."><Input id="user-national-id" name="national_id" maxLength={32} autoComplete="off" defaultValue={data?.national_id || ""} /></Field>
            </div>
            {isEdit && <label htmlFor="user-clear-national-id" className="flex items-start gap-2 text-ux-caption text-orac-danger-text"><Input id="user-clear-national-id" type="checkbox" name="clear_national_id" value="true" className="!w-auto mt-0.5" /><span>Clear the saved National ID from this Technician profile</span></label>}
          </fieldset>
        )}

        {!isClientViewer(role) && (
          <fieldset className={group}>
            <legend className={legend}>Payroll</legend>
            <Field id="user-employee-code" label="Payroll employee code" hint="Use the employee code from the approved payroll source. The Staff ID stays separate.">
              <Input id="user-employee-code" name="employee_code" maxLength={32} autoComplete="off" defaultValue={data?.employee_code || ""} />
            </Field>
          </fieldset>
        )}

        {tech && (
          <fieldset className={group}>
            <legend className={legend}>Payment details <Badge tone="info">Technicians</Badge></legend>
            <p className="text-ux-caption text-orac-text-muted">Bank and EcoCash details are encrypted and omitted from the ordinary user list. On edit, blank means keep the existing value. Enter a replacement to update it.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="user-payment-method" label="Payment method"><Select id="user-payment-method" name="payment_method" defaultValue={data?.payment_method || ""}><option value="">Leave unchanged / not set</option><option value="ecocash">EcoCash</option><option value="bank">Bank</option></Select></Field>
              <Field id="user-phone" label="EcoCash / phone number" hint="Digits, spaces and + only"><Input id="user-phone" name="ecocash_number" maxLength={20} inputMode="tel" autoComplete="off" defaultValue={data?.ecocash_number || ""} /></Field>
              <Field id="user-bank" label="Bank name (if not EcoCash)"><Select id="user-bank" name="bank_name" defaultValue={data?.bank_name || ""}><option value="">None / EcoCash preferred</option>{ZIM_BANKS.map((b) => <option key={b} value={b}>{b}</option>)}</Select></Field>
              <Field id="user-bank-account" label="Bank account number" hint="Letters, digits, spaces and dashes"><Input id="user-bank-account" name="bank_account" maxLength={32} autoComplete="off" defaultValue={data?.bank_account || ""} /></Field>
              <Field id="user-bank-branch" label="Bank branch code"><Input id="user-bank-branch" name="bank_branch" maxLength={16} autoComplete="off" defaultValue={data?.bank_branch || ""} /></Field>
            </div>
            {isEdit && <label className="flex items-start gap-2 text-ux-caption text-orac-danger-text"><Input type="checkbox" name="clear_payment_details" value="true" className="!w-auto mt-0.5" /><span>Clear all saved bank and EcoCash details for this Technician</span></label>}
            <p className="text-ux-caption text-orac-text-muted">Assign work sites through the Operations Job Card roster. Set approved wage rates through the governed Finance rate books; this account form does not create or change payroll rates.</p>
          </fieldset>
        )}

        <fieldset className={group}>
          <legend className={legend}>Status</legend>
          <Field id="user-status" label="Account status">
            <Select id="user-status" name="is_active" defaultValue={data ? String(data.is_active) : "true"}><option value="true">Active</option><option value="false">Inactive / Suspended</option></Select>
          </Field>
        </fieldset>

        <div className="flex justify-end gap-3 pt-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? "Saving..." : "Save User"}</Button>
        </div>
      </form>
    </Modal>
  );
}
