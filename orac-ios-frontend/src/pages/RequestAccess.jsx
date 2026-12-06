import React, { useEffect, useRef, useState } from "react";
import ErrorSummary from "../components/ui/ErrorSummary.jsx";
import { problemFor, validateAccessRequest, withoutProblems } from "../authFormModel.js";
import { Link } from "react-router-dom";
import { accessRequests } from "../api/client.js";
import SearchableSelect from "../components/SearchableSelect.jsx";
import AuthShell from "../components/ui/AuthShell.jsx";

// Matches REQUESTABLE_ROLES in accessRequestsController.js exactly.
// "Admin" is intentionally not offered here — see that file's comment for why.
const ROLE_OPTIONS = [
  { value: "Management", label: "Management", hint: "Oversee operations and review reports." },
  { value: "Sales", label: "Sales", hint: "Handle service requests and prepare quotations." },
  { value: "Finance", label: "Finance", hint: "Review purchase orders, invoices and payments." },
  { value: "Operations", label: "Operations", hint: "Plan and dispatch field work." },
  { value: "Technician", label: "Technician", hint: "See assigned jobs and record your work." },
  { value: "Supervisor", label: "Supervisor", hint: "Review assigned field work and timesheets." },
  { value: "Client Viewer", label: "Client Viewer", hint: "See your company's quotes and invoices." }
];

export default function RequestAccess() {
  const [form, setForm] = useState({ name: "", email: "", requested_role: "", reason: "" });
  const [error, setError] = useState("");
  const [problems, setProblems] = useState([]); // Batch 5.3
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const roleHelp = useRef(null);
  const [roleHelpOpen, setRoleHelpOpen] = useState(false);

  useEffect(() => {
    function dismissRoleHelp(event) {
      const disclosure = roleHelp.current;
      if (disclosure?.open && !disclosure.contains(event.target)) disclosure.open = false;
    }
    document.addEventListener("pointerdown", dismissRoleHelp);
    return () => document.removeEventListener("pointerdown", dismissRoleHelp);
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    const found = validateAccessRequest(form);
    setProblems(found);
    if (found.length) return;
    setBusy(true);
    try {
      await accessRequests.submit(form);
      setSubmitted(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell tag="Access Provisioning" maxWidth="max-w-[460px]">
            <div className="mb-6">
              <h1 className="text-2xl font-bold tracking-tight text-orac-text-primary sm:text-3xl">
                Request access
              </h1>
              <p className="mt-2 text-sm text-orac-text-secondary">
                An administrator reviews your request and decides what access to grant.
              </p>
            </div>

            {submitted ? (
              <div role="status" className="rounded-xl border border-orac-success-border bg-orac-success-bg p-6 text-orac-text-primary shadow-xs">
                <div className="flex items-center gap-2 font-bold text-orac-success-text">
                  <svg className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                  </svg>
                  Request Successfully Submitted
                </div>
                <p className="mt-3 text-sm text-orac-text-secondary leading-relaxed">
                  Your request was recorded for review. Contact your ORAC administrator if you need an update.
                </p>
                <Link
                  to="/login"
                  className="mt-6 inline-flex items-center font-semibold text-orac-accent hover:underline"
                >
                  ← Back to sign in
                </Link>
              </div>
            ) : (
              <form noValidate onSubmit={handleSubmit} className="space-y-4">
                <ErrorSummary problems={problems} fieldIds={{ name: "request-name", email: "request-email", requested_role: "request-role" }} serverError={error} />
                <div>
                  <label htmlFor="request-name" className="mb-1.5 block text-sm font-semibold text-orac-text-primary">
                    Full name
                  </label>
                  <input
                    id="request-name"
                    name="name"
                    autoComplete="name"
                    value={form.name}
                    onChange={(e) => { setForm((f) => ({ ...f, name: e.target.value })); setProblems((p) => withoutProblems(p, "name")); }}
                    placeholder="e.g. John Moyo"
                    aria-invalid={problemFor(problems, "name") ? true : undefined}
                    aria-describedby={problemFor(problems, "name") ? "request-name-error" : undefined}
                    className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2.5 text-base text-orac-text-primary placeholder:text-orac-text-muted focus:border-orac-accent focus:outline-none focus:ring-4 focus:ring-orac-focus-ring/10 transition-all"
                  />
                  {problemFor(problems, "name") && <p id="request-name-error" className="mt-1.5 text-ux-secondary font-semibold text-orac-danger-text">{problemFor(problems, "name")}</p>}
                </div>

                <div>
                  <label htmlFor="request-email" className="mb-1.5 block text-sm font-semibold text-orac-text-primary">
                    Email address
                  </label>
                  <input
                    id="request-email"
                    name="email"
                    autoComplete="email"
                    inputMode="email"
                    type="email"
                    value={form.email}
                    onChange={(e) => { setForm((f) => ({ ...f, email: e.target.value })); setProblems((p) => withoutProblems(p, "email")); }}
                    placeholder="john.moyo@oracsystems.com"
                    aria-invalid={problemFor(problems, "email") ? true : undefined}
                    aria-describedby={problemFor(problems, "email") ? "request-email-error" : undefined}
                    className="w-full min-h-[44px] rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2.5 text-base text-orac-text-primary placeholder:text-orac-text-muted focus:border-orac-accent focus:outline-none focus:ring-4 focus:ring-orac-focus-ring/10 transition-all"
                  />
                  {problemFor(problems, "email") && <p id="request-email-error" className="mt-1.5 text-ux-secondary font-semibold text-orac-danger-text">{problemFor(problems, "email")}</p>}
                </div>

                <div>
                  <p id="request-role-label" className="mb-1.5 block text-sm font-semibold text-orac-text-primary">
                    Requested role
                  </p>
                  <SearchableSelect
                    id="request-role"
                    ariaLabel="Requested role"
                    ariaDescribedBy="request-role-hint"
                    options={ROLE_OPTIONS}
                    value={form.requested_role}
                    onChange={(v) => { setForm((f) => ({ ...f, requested_role: v })); setProblems((p) => withoutProblems(p, "requested_role")); }}
                    placeholder="Select a role..."
                  />
                  {problemFor(problems, "requested_role") && <p id="request-role-error" className="mt-1.5 text-ux-secondary font-semibold text-orac-danger-text">{problemFor(problems, "requested_role")}</p>}
                  <p id="request-role-hint" className="mt-1.5 text-ux-secondary text-orac-text-secondary">
                    Choose the role that matches your work. Admin access is assigned separately.
                  </p>
                  <details ref={roleHelp} onToggle={(event) => setRoleHelpOpen(event.currentTarget.open)} className="mt-1 text-ux-secondary text-orac-text-secondary" onKeyDown={(event) => {
                    if (event.key === "Escape" && event.currentTarget.open) {
                      event.stopPropagation();
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector("summary")?.focus();
                    }
                  }}>
                    <summary aria-expanded={roleHelpOpen} aria-controls="request-role-glossary" className="w-fit cursor-pointer py-2 font-semibold text-orac-accent">Help choosing a role</summary>
                    <dl id="request-role-glossary" className="space-y-2 rounded-lg border border-orac-border p-3">
                      {ROLE_OPTIONS.map(({ value, label, hint }) => (
                        <div key={value}>
                          <dt className="font-semibold text-orac-text-primary">{label}</dt>
                          <dd>{hint}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </div>

                <div>
                  <label htmlFor="request-reason" className="mb-1.5 block text-sm font-semibold text-orac-text-primary">
                    Reason (optional)
                  </label>
                  <textarea
                    id="request-reason"
                    name="reason"
                    value={form.reason}
                    onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                    rows={3}
                    placeholder="e.g. Joining the field service team, need dispatch access"
                    className="w-full rounded-lg border border-orac-border-strong bg-orac-canvas px-3.5 py-2.5 text-base text-orac-text-primary placeholder:text-orac-text-muted focus:border-orac-accent focus:outline-none focus:ring-4 focus:ring-orac-focus-ring/10 transition-all"
                  />
                </div>


                <button
                  type="submit"
                  disabled={busy}
                  className="w-full min-h-[44px] rounded-lg bg-orac-accent hover:bg-orac-accent-strong text-white font-semibold py-3 text-base shadow-xs disabled:opacity-50 transition-all cursor-pointer"
                >
                  {busy ? "Submitting..." : "Submit request"}
                </button>

                <div className="space-y-1 text-ux-secondary text-orac-text-secondary">
                  <h2 className="font-semibold text-orac-text-primary">What happens next</h2>
                  <p>An ORAC administrator reviews the request. They can tell you when your access is ready.</p>
                </div>

                <div className="pt-2 text-center">
                  <Link to="/login" className="text-sm font-semibold text-orac-accent hover:underline">
                    ← Back to sign in
                  </Link>
                </div>
              </form>
            )}

            <footer className="mt-8 border-t border-orac-border pt-4 text-center text-xs text-orac-text-muted">
              <p>Orac-IOS · Orac Industrial Operations System</p>
              <p className="mt-1">&copy; {new Date().getFullYear()} Handon Enterprises (Pvt) Ltd, trading as Orac Systems.</p>
              <a className="mt-2 inline-block font-semibold text-orac-accent hover:underline" href="https://oracsystems.co.zw" target="_blank" rel="noreferrer">
                Company site
              </a>
            </footer>
    </AuthShell>
  );
}
