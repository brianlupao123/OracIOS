// Orac-IOS API client.
// Verified against src/router.js, authController.js, coreController.js,
// stateMachine.js. See ORAC_API_CONTRACT_REFERENCE.md for the source-checked
// contract this file implements.

const BASE = (import.meta.env.VITE_API_BASE_URL || "/api").replace(/\/$/, "");

function getToken() {
  return localStorage.getItem("orac_token") || "";
}

function setSession(user, token) {
  localStorage.setItem("orac_token", token);
  localStorage.setItem("orac_user", JSON.stringify(user));
}

function clearSession() {
  localStorage.removeItem("orac_token");
  localStorage.removeItem("orac_user");
}

function getCachedUser() {
  const raw = localStorage.getItem("orac_user");
  try { return raw ? JSON.parse(raw) : null; }
  catch { clearSession(); return null; }
}

const sessionExpiredListeners = new Set();

function notifySessionExpired() {
  clearSession();
  for (const listener of sessionExpiredListeners) {
    try { listener(); } catch { /* One UI listener must not affect another. */ }
  }
}

export function onSessionExpired(listener) {
  sessionExpiredListeners.add(listener);
  return () => sessionExpiredListeners.delete(listener);
}

// --- Test-only UAT state gate (UAT Closure phase) ------------------------
// Compiles to `false` unless a build is deliberately produced with
// VITE_UAT_STATE_MODE=true (see .env.uat / package.json "build:uat"). The
// ordinary `npm run build` (production) does not define this flag, so it
// is absent from normal and deployed-production builds by construction,
// not by a runtime check that could be bypassed. When enabled, it may only
// short-circuit read requests to a deterministic, already-existing UI
// state or replay the app's own real session-expiry pathway below. It
// never mutates backend data, never issues a request in "error"/"empty"
// mode, and never touches role or auth-decision logic.
const UAT_STATE_MODE_ENABLED = import.meta.env.VITE_UAT_STATE_MODE === "true";

// Read paths this file's own exports (collections.list, notifications.list,
// inventory.listStockItems/listSuppliers, accessRequests.list) are known to
// resolve to an array. Object-shaped reads (e.g. /summary, /reports/:name)
// are intentionally excluded: forcing an unverified object shape to `[]`
// risks a page crash rather than a genuine empty state, so those remain
// out of scope until the consuming page source can be reviewed (see
// FINAL_DELIVERY_READINESS.md).
const UAT_EMPTY_ARRAY_PATH_PREFIXES = ["/notifications", "/inventory/stock_items", "/inventory/suppliers", "/access_requests"];
function isKnownArrayReadPath(path) {
  return UAT_EMPTY_ARRAY_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function uatStateFromUrl() {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("uatState");
}

export const uatState = {
  isEnabled() { return UAT_STATE_MODE_ENABLED; },
  mode() { return UAT_STATE_MODE_ENABLED ? uatStateFromUrl() : null; },
  // Test-only: replays the app's real session-expiry pathway (the same
  // clearSession + listener notification restoreSession/401 handling
  // already uses below), rather than fabricating a separate UI. A no-op
  // whenever the build-time flag is absent.
  simulateSessionExpired() {
    if (!UAT_STATE_MODE_ENABLED) return;
    notifySessionExpired();
  }
};

// Above the server's own 30 s save-queue limit, so its clearer "please try again"
// answer normally arrives first.
export const REQUEST_TIMEOUT_MS = 60_000;

export const BAD_RESPONSE_TEXT = "ORAC did not answer properly. It may be restarting. Please try again in a minute.";

// "Internal server error." tells a person nothing they can act on. Clear server messages are kept.
export function serverErrorText(status, message, method = "GET") {
  if (status < 500 || !/^internal server error\.?$/i.test(String(message || "").trim())) return message;
  return String(method).toUpperCase() === "GET"
    ? "Something went wrong on our side. Please try again in a minute."
    : "Something went wrong on our side, so your change may not have been saved. Refresh to check, then try again.";
}

async function request(path, options = {}) {
  if (UAT_STATE_MODE_ENABLED) {
    const mode = uatStateFromUrl();
    if (mode === "error") {
      // Test-only: no fetch is made. The same thrown-Error shape a real
      // failed request already produces is replayed so each page's own
      // existing error UI renders against real component code.
      throw new Error("Simulated UAT error state (test-only; no backend contact was made).");
    }
    if (mode === "empty" && (!options.method || options.method === "GET") && isKnownArrayReadPath(path)) {
      return [];
    }
  }
  if (import.meta.env.PROD && !import.meta.env.VITE_API_BASE_URL) {
    throw new Error("The service is not connected yet. Please try again later.");
  }
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  // A request with no deadline left buttons on "Saving..." indefinitely when the server
  // stalled (staging, 14 December 2026). Give up after REQUEST_TIMEOUT_MS and say so.
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...fetchOptions } = options;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const callerSignal = fetchOptions.signal;
  const forwardAbort = () => controller?.abort(callerSignal?.reason);
  if (callerSignal?.aborted) forwardAbort();
  else callerSignal?.addEventListener?.("abort", forwardAbort, { once: true });
  let timedOut = false;
  const timer = controller && timeoutMs > 0
    ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs)
    : null;

  let res;
  try {
    res = await fetch(`${BASE}${path}`, { ...fetchOptions, headers, ...(controller ? { signal: controller.signal } : {}) });
  } catch (cause) {
    if (timedOut) {
      // Kept as a network-style failure so pages hold on to unsent drafts.
      const error = new Error("The server took too long to answer. Your change may not have been saved. Refresh to check, then try again.");
      error.network = true;
      error.timeout = true;
      error.cause = cause;
      throw error;
    }
    if (callerSignal?.aborted) throw cause;
    // No answer from the server at all (offline, DNS, dropped connection). Marked
    // so a page can keep an unsent draft instead of treating it as a server refusal.
    const error = new Error("Could not reach the server. Check your connection and try again.");
    error.network = true;
    error.cause = cause;
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    callerSignal?.removeEventListener?.("abort", forwardAbort);
  }
  const contentType = res.headers?.get?.("content-type") || "";
  const canReadText = typeof res.text === "function";
  const rawBody = canReadText ? await res.text() : "";
  let body;
  try {
    body = canReadText ? (rawBody ? JSON.parse(rawBody) : null) : await res.json();
  } catch {
    body = null;
  }

  const isJsonContent = !contentType || contentType.toLowerCase().includes("application/json");
  if (!isJsonContent || !body) {
    // No status is set: this answer did not come from ORAC, so it must never count as "signed out" or "refused".
    const responseKind = rawBody.trimStart().startsWith("<") ? "HTML" : "non-JSON data";
    const error = new Error(BAD_RESPONSE_TEXT);
    error.detail = `The service returned ${responseKind} instead of API data (HTTP ${res.status}).`; // for support
    throw error;
  }

  if (!res.ok || body.success !== true) {
    const message = serverErrorText(res.status, body.message, options.method) || `Request failed (${res.status})`;
    if (res.status === 401) {
      // A rejected sign-in factor is not an expired authenticated session.
      if (!options.authFlow) notifySessionExpired();
      const error = new Error(message);
      if (!options.authFlow) error.sessionExpired = true;
      error.status = res.status;
      throw error;
    }
    // The status lets a page tell "not allowed" or "changed under you" from a
    // generic failure without parsing the message text.
    const error = new Error(message);
    error.status = res.status;
    if (body.code) error.code = body.code; // machine-readable server code (e.g. STALE_HASH)
    if (Array.isArray(body.issues)) error.issues = body.issues;
    if (Array.isArray(body.problems)) error.problems = body.problems; // what still blocks an invoice pack
    throw error;
  }
  // Every backend response is { success: true, data: ... } â€” always unwrap.
  return body.data;
}

export const auth = {
  async login(email, password) {
    const data = await request("/auth/login", {
      method: "POST",
      authFlow: true,
      body: JSON.stringify({ email, password })
    });
    // Protected roles receive a short-lived challenge, never a session here.
    if (data?.status === "verification_required") return data;
    if (!data?.user || !data?.token) throw new Error("The service returned an incomplete sign-in response.");
    setSession(data.user, data.token);
    return data.user;
  },
  async verifyLoginCode(email, challengeId, value, recovery = false) {
    const data = await request("/auth/totp/verify", {
      method: "POST",
      authFlow: true,
      body: JSON.stringify({ email, challenge_id: challengeId, [recovery ? "recovery_code" : "code"]: value })
    });
    if (!data?.user || !data?.token) throw new Error("The service returned an incomplete verification response.");
    setSession(data.user, data.token);
    return data.user;
  },
  startTotpEnrollment(email, password, ticket) {
    return request("/auth/totp/enrollment/start", {
      method: "POST",
      authFlow: true,
      body: JSON.stringify({ email, password, ticket })
    });
  },
  confirmTotpEnrollment(email, enrollmentId, code) {
    return request("/auth/totp/enrollment/confirm", {
      method: "POST",
      authFlow: true,
      body: JSON.stringify({ email, enrollment_id: enrollmentId, code })
    });
  },
  async restoreSession() {
    if (!getToken()) return null;
    try {
      const user = await request("/auth/me");
      setSession(user, getToken());
      return user;
    } catch (err) {
      // Only the server's refusal ends a sign-in. A dropped connection or a server restart says nothing about it, so the
      // person stays signed in and each page reports that it could not load. The server still checks every request.
      if (![401, 403, 404].includes(err.status)) return getCachedUser();
      clearSession();
      return null;
    }
  },
  logout() {
    clearSession();
    // Explicit logout also removes unsent offline drafts from this device. Session
    // expiry deliberately does not, so work in progress survives a timeout.
    // The prefix is the same one offlineDraftModel.js uses (a test keeps them equal);
    // it is repeated here because this file must stay free of relative imports.
    try {
      const doomed = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && (key.startsWith("orac-draft:v1:") || key.startsWith("orac_draft_bulk_timesheets_"))) doomed.push(key);
      }
      doomed.forEach((key) => localStorage.removeItem(key));
    } catch { /* storage unavailable */ }
  },
  getCachedUser,
  getToken
};

export const collections = {
  list(name) {
    // e.g. list("quotes"), list("dispatch_cards"), list("field_worksheets")
    return request(`/${name}`);
  }
};

export const summary = {
  get() {
    return request("/summary");
  }
};

export const assistant = {
  health() {
    return request("/ai/health");
  },
  briefing() {
    return request("/ai/briefing", { method: "POST", body: JSON.stringify({}) });
  },
  attention() {
    return request("/ai/attention", { method: "POST", body: JSON.stringify({}) });
  },
  explain(metric) {
    return request("/ai/explain", { method: "POST", body: JSON.stringify({ metric }) });
  },
  chat(message, lastContext = null) {
    return request("/ai/chat", { method: "POST", body: JSON.stringify({ message, lastContext }) });
  },
  workflow(articleId) {
    return request("/ai/workflow", { method: "POST", body: JSON.stringify({ article_id: articleId }) });
  },
  recordAnalysis(recordType, recordId) {
    return request("/ai/record-analysis", { method: "POST", body: JSON.stringify({ record_type: recordType, record_id: recordId }) });
  },
  flag(requestId) {
    return request("/ai/feedback", { method: "POST", body: JSON.stringify({ request_id: requestId }) });
  }
};

export const quotes = {
  // Everything Sales can put on a line for this client: approved prices, stores items, vehicles and trades.
  itemOptions(clientId = "") {
    return request(`/quote-item-options${clientId ? `?client_id=${encodeURIComponent(clientId)}` : ""}`);
  },
  create(payload) {
    return request("/quotes", { method: "POST", body: JSON.stringify(payload) });
  },
  update(id, payload) {
    return request(`/quotes/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) });
  },
  // The official Pastel quotation number (QU…), linked beside ORAC's own number. null removes a mistaken link.
  linkQuoteNumber(id, pastelReference) {
    return request(`/quotes/${encodeURIComponent(id)}/linked-quote-number`, { method: "POST", body: JSON.stringify({ pastel_reference: pastelReference }) });
  },
  cancel(id) {
    return request(`/quotes/${encodeURIComponent(id)}/cancel`, { method: "POST", body: JSON.stringify({}) });
  },
  transition(id, targetState, extra = {}) {
    // Confirmed field name: target_state, not to_status.
    return request(`/quotes/${id}/transition`, {
      method: "POST",
      body: JSON.stringify({ target_state: targetState, ...extra })
    });
  },
  verifyPo(id, po_reference, po_amount, extra = {}) {
    return request(`/quotes/${id}/po`, {
      method: "POST",
      body: JSON.stringify({ po_reference, po_amount, ...extra })
    });
  },
  rejectPo(id, reason) {
    return request(`/quotes/${id}/reject-po`, {
      method: "POST",
      body: JSON.stringify({ reason })
    });
  },
  createRevision(id, payload) {
    return request(`/quotes/${encodeURIComponent(id)}/revisions`, { method: "POST", body: JSON.stringify(payload) });
  },
  recordAmendedPoEvidence(id, payload) {
    return request(`/quotes/${encodeURIComponent(id)}/amended-po-evidence`, { method: "POST", body: JSON.stringify(payload) });
  }
};

export const purchaseOrders = {
  approveAmendment(poId, { new_amount, reason } = {}) {
    const body = { new_amount };
    if (typeof reason === "string" && reason.trim()) body.reason = reason.trim();
    return request(`/purchase_orders/${encodeURIComponent(poId)}/amendments`, { method: "POST", body: JSON.stringify(body) });
  }
};

// Evidence for one Job Card: Sales sends it, the client answers, and Finance records the invoice it issued in Pastel.
const uploadTimeout = { timeoutMs: 3 * REQUEST_TIMEOUT_MS };
export const invoicePacks = {
  list() { return request("/invoice-packs"); },
  get(jobId, jobIds = null) {
    const selection = Array.isArray(jobIds) && jobIds.length ? `?job_ids=${jobIds.map(encodeURIComponent).join(",")}` : "";
    return request(`/dispatch_cards/${encodeURIComponent(jobId)}/invoice-pack${selection}`);
  },
  send(jobId, payload) { return request(`/dispatch_cards/${encodeURIComponent(jobId)}/invoice-pack`, { method: "POST", body: JSON.stringify(payload) }); },
  forClient() { return request("/client/invoice-packs"); },
  decide(packId, payload) { return request(`/client/invoice-packs/${encodeURIComponent(packId)}/decision`, { method: "POST", body: JSON.stringify(payload) }); },
  recordSent(packId, sent_reference) { return request("/invoice-packs/" + encodeURIComponent(packId) + "/record-sent", { method: "POST", body: JSON.stringify({ sent_reference }) }); },
  recordReply(packId, payload) { return request("/invoice-packs/" + encodeURIComponent(packId) + "/client-email-reply", { method: "POST", body: JSON.stringify(payload), ...uploadTimeout }); },
  downloadEmailDraft(packId) { return downloadFile("/invoice-packs/" + encodeURIComponent(packId) + "/email-draft", "invoice-email-draft.eml"); },
  sendEmail(packId, payload) { return request("/invoice-packs/" + encodeURIComponent(packId) + "/send-email", { method: "POST", body: JSON.stringify(payload), timeoutMs: 3 * REQUEST_TIMEOUT_MS }); },
  recoverEmail(packId, payload) { return request("/invoice-packs/" + encodeURIComponent(packId) + "/email-recovery", { method: "POST", body: JSON.stringify(payload) }); },
  recordInvoice(packId, payload) { return request(`/invoice-packs/${encodeURIComponent(packId)}/issued-invoice`, { method: "POST", body: JSON.stringify(payload), ...uploadTimeout }); },
  recordAmendedPo(poId, payload) { return request(`/purchase_orders/${encodeURIComponent(poId)}/client-amendments`, { method: "POST", body: JSON.stringify(payload), ...uploadTimeout }); },
  decideAmendedPo(requestId, payload) { return request(`/po-amendment-requests/${encodeURIComponent(requestId)}/decision`, { method: "POST", body: JSON.stringify(payload) }); }
};

// V5 signature evidence. Evidence-only: no account, role, OTP or rate is sent or read.
export const v5Signature = {
  state(sheetId) { return request(`/field_worksheets/${encodeURIComponent(sheetId)}/v5-signature-state`); },
  recordPaper(sheetId, payload) { return request(`/field_worksheets/${encodeURIComponent(sheetId)}/v5-paper-signature`, { method: "POST", body: JSON.stringify(payload) }); },
  confirm(sheetId, payload) { return request(`/field_worksheets/${encodeURIComponent(sheetId)}/v5-supervisor-confirmation`, { method: "POST", body: JSON.stringify(payload) }); },
  contacts(dispatchId) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/v5-client-supervisor-contacts`); },
  addContact(dispatchId, payload) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/v5-client-supervisor-contacts`, { method: "POST", body: JSON.stringify(payload) }); },
  withdrawContact(contactId) { return request(`/v5-client-supervisor-contacts/${encodeURIComponent(contactId)}/withdraw`, { method: "POST", body: JSON.stringify({}) }); }
};

// V5 invoice writer. Requests name evidence only; money, tax and numbering are
// calculated by the server. Both V5 server flags remain authoritative.
export const v5InvoiceWriter = {
  workspace(dispatchId) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/v5-invoice-draft-workspace`); },
  drafts(dispatchId) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/v5-invoice-drafts`); },
  createDraft(dispatchId, payload) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/v5-invoice-drafts`, { method: "POST", body: JSON.stringify(payload) }); },
  issueDraft(draftId, payload) { return request(`/v5-invoice-drafts/${encodeURIComponent(draftId)}/issue`, { method: "POST", body: JSON.stringify(payload) }); }
};

// Legacy billing uses a separate controlled path from the V5 evidence writer.
// The server calculates all money and evidence from stored records; this client
// sends only a retry-safe command key.
export const legacyInvoiceDrafts = {
  list(dispatchId) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/legacy-invoice-drafts`); },
  create(dispatchId, payload) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/legacy-invoice-drafts`, { method: "POST", body: JSON.stringify(payload) }); },
  issue(draftId, payload) { return request(`/legacy-invoice-drafts/${encodeURIComponent(draftId)}/issue`, { method: "POST", body: JSON.stringify(payload) }); }
};

export const invoices = {
  settlement(invoiceId) { return request(`/invoices/${encodeURIComponent(invoiceId)}/settlement`); },
  recordPayment(invoiceId, { idempotency_key, ...payment }) {
    return request(`/invoices/${encodeURIComponent(invoiceId)}/payments`, {
      method: "POST", headers: { "Idempotency-Key": idempotency_key }, body: JSON.stringify(payment)
    });
  },
  voidPayment(invoiceId, paymentId, reason) {
    return request(`/invoices/${encodeURIComponent(invoiceId)}/payments/${encodeURIComponent(paymentId)}/void`, {
      method: "POST", body: JSON.stringify({ reason })
    });
  },
  createCreditNote(invoiceId, { idempotency_key, ...creditNote }) {
    return request(`/invoices/${encodeURIComponent(invoiceId)}/credit-notes`, {
      method: "POST", headers: { "Idempotency-Key": idempotency_key }, body: JSON.stringify(creditNote)
    });
  },
  issueCreditNote(creditNoteId, idempotency_key) {
    return request(`/credit-notes/${encodeURIComponent(creditNoteId)}/issue`, {
      method: "POST", body: JSON.stringify({ idempotency_key })
    });
  },
  void(invoiceId, reason) {
    return request(`/invoices/${encodeURIComponent(invoiceId)}/void`, { method: "POST", body: JSON.stringify({ reason }) });
  }
};

export const salesPortfolio = {
  dispatches() { return request(`/sales-portfolio/dispatches`); },
  dispatchProgress(dispatchId) { return request(`/sales-portfolio/dispatches/${encodeURIComponent(dispatchId)}/progress`); },
  approvedWork(dispatchId) { return request(`/sales-portfolio/dispatches/${encodeURIComponent(dispatchId)}/approved-work`); },
  materials(dispatchId) { return request(`/sales-portfolio/dispatches/${encodeURIComponent(dispatchId)}/materials`); },
  invoices() { return request(`/sales-portfolio/invoices`); },
  purchaseOrders() { return request(`/sales-portfolio/purchase_orders`); }
};

export const dispatch = {
  // Read-only, role-scoped operational summary. The server removes financial
  // values and assignment details that the current role is not allowed to see.
  jobCard(dispatchId) {
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/job-card`);
  },
  invoiceReadiness(dispatchId) {
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/invoice-readiness`);
  },
  v5BillingReadiness(dispatchId) {
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/v5-billing-readiness`);
  },
  addTimesheet(dispatchId, hours_logged, hourly_rate, extra = {}) {
    // Timesheets: hours_logged + hourly_rate (feeds invoice labor total).
    return request(`/dispatch_cards/${dispatchId}/timesheets`, {
      method: "POST",
      body: JSON.stringify({ hours_logged, hourly_rate, ...extra })
    });
  },
  addMaterialUsage(dispatchId, payload) {
    return request(`/dispatch_cards/${dispatchId}/materials`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },
  // Kiosk and Technician time entries on one dispatch, for the roles allowed to read them.
  // The server never returns a rate on these reads.
  timesheets(dispatchId, workDate) {
    const query = workDate ? `?work_date=${encodeURIComponent(workDate)}` : "";
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/timesheets${query}`);
  },
  // Plain-language stock status for materials already used on this assigned job only.
  materialStatus(dispatchId) {
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/materials/status`);
  },
  // Admin/Operations: roster plus a Supervisor picker, and the way to resolve "no Supervisor assigned".
  roster(dispatchId) {
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/roster`);
  },
  assignTechnician(dispatchId, technicianId) {
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/roster`, {
      method: "POST",
      body: JSON.stringify({ technician_id: technicianId })
    });
  },
  assignSupervisor(dispatchId, supervisorId) {
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/supervisor`, {
      method: "POST",
      body: JSON.stringify({ supervisor_id: supervisorId })
    });
  },
  // RATE-1: Operations-only local shift time window. Omitting both fields clears it.
  // No hours, rate, or overtime calculation is performed by this call or anywhere it is read.
  setScheduleWindow(dispatchId, { startTime, endTime } = {}) {
    const body = startTime === undefined && endTime === undefined
      ? {}
      : { start_time: startTime, end_time: endTime };
    return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/schedule-window`, {
      method: "PATCH",
      body: JSON.stringify(body)
    });
  },
  createWorksheet(dispatchId, payload) {
    // Worksheets: hours (not hours_logged), activity, outcomes, etc.
    // client_request_id is generated once on the device and reused on every retry (including from the
    // offline outbox). It is sent in the body and as Idempotency-Key so the server can recognise a
    // repeated submission and return the original Timesheet instead of creating a second one.
    const headers = payload?.client_request_id ? { "Idempotency-Key": payload.client_request_id } : undefined;
    return request(`/dispatch_cards/${dispatchId}/worksheets`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });
  }
};

// Worksheet = the automatically generated monthly register. It is consolidated on the server
// from approved Timesheets; no call here sends or receives hours entered by hand, a rate, an
// amount or a cost.
// Phase 3: certified hours vs quoted / PO hours. The server removes money figures for roles that may not see them.
export const poVariance = {
  forRegister(registerId) { return request(`/worksheet_registers/${encodeURIComponent(registerId)}/po-variance`); },
  forDispatch(dispatchId) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/po-variance`); },
  attachEvidence(quoteId, payload) { return request(`/quotes/${encodeURIComponent(quoteId)}/po-scope-evidence`, { method: "POST", body: JSON.stringify(payload) }); }
};

export const worksheetRegisters = {
  list() { return request("/worksheet_registers"); },
  get(id) { return request(`/worksheet_registers/${encodeURIComponent(id)}`); },
  // Read-only roll-up preview: computes exactly what Consolidate will save and writes nothing.
  preview(payload) { return request("/worksheet_registers/preview", { method: "POST", body: JSON.stringify(payload) }); },
  create(payload) { return request("/worksheet_registers", { method: "POST", body: JSON.stringify(payload) }); },
  update(id, payload) { return request(`/worksheet_registers/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  build(id) { return request(`/worksheet_registers/${encodeURIComponent(id)}/build`, { method: "POST", body: JSON.stringify({}) }); },
  acknowledge(id, keys, note) { return request(`/worksheet_registers/${encodeURIComponent(id)}/acknowledge`, { method: "POST", body: JSON.stringify({ keys, note }) }); },
  submit(id) { return request(`/worksheet_registers/${encodeURIComponent(id)}/submit`, { method: "POST", body: JSON.stringify({}) }); },
  review(id, decision, comment = "") { return request(`/worksheet_registers/${encodeURIComponent(id)}/review`, { method: "POST", body: JSON.stringify({ decision, comment }) }); },
  cancel(id, reason) { return request(`/worksheet_registers/${encodeURIComponent(id)}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }); },
  reconcile(id) { return request(`/worksheet_registers/${encodeURIComponent(id)}/reconcile`, { method: "POST", body: JSON.stringify({ confirm: true }) }); }
};

// Read-only view of legacy records (Daily Time Sheets, Contractor Logs, Timesheets recorded
// before Normal / 1.5 / 2.0) in the one Timesheet shape. Never writes.
export const legacyTimesheets = {
  list() { return request("/legacy_timesheets"); }
};

export const worksheets = {
  submit(id, payload = {}) {
    return request(`/field_worksheets/${id}/submit`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },
  review(id, decision, comment = "") {
    return request(`/field_worksheets/${id}/review`, {
      method: "POST",
      body: JSON.stringify({ decision, comment })
    });
  },
  // Edit a Draft or Returned worksheet in place (server refuses anything else).
  update(id, payload) {
    return request(`/field_worksheets/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) });
  },
  // A correction after acknowledgement or approval is a new linked revision, never an in-place edit.
  revise(id, reason) {
    return request(`/field_worksheets/${encodeURIComponent(id)}/revise`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  // Client Viewer only. The server takes identity from the signed-in account; only the
  // typed signer name, declared role and an explicit confirmation are sent.
  clientAcknowledge(id, { signer_name, signer_role }) {
    return request(`/field_worksheets/${encodeURIComponent(id)}/client-acknowledge`, {
      method: "POST",
      body: JSON.stringify({ signer_name, signer_role, acknowledgement: true })
    });
  },
  listOwnClient() {
    return request("/field_worksheets/mine/client");
  }
};

// Active Technician profiles (name, trade, national ID) for the Timesheet technician picker.
// Read-only. The server decides which roles may read it and returns only active Technicians.
export const technicianProfiles = {
  list() { return request("/technician-profiles"); },
  // National IDs stay on the server: it answers only which worker each ID belongs to.
  match(ids) { return request("/technician-profiles/match", { method: "POST", body: JSON.stringify({ ids }) }); }
};

// A photo or PDF of a signed sheet, stored once and linked to every Timesheet typed from it.
export const paperFiles = {
  upload(dispatchCardId, content) {
    return request("/paper-files", {
      method: "POST", timeoutMs: 3 * REQUEST_TIMEOUT_MS,
      body: JSON.stringify({ dispatch_card_id: dispatchCardId, content })
    });
  },
  // Returns the file itself (a Blob). The link needs the signed-in session, so it cannot be opened directly.
  async open(id) {
    const res = await fetch(`${BASE}/paper-files/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || "The signed paper could not be opened.");
    return res.blob();
  }
};

// One signed crew sheet: every row is saved, or none.
export const paperSheets = {
  removeDraft(id) { return request(`/field_worksheets/${encodeURIComponent(id)}/remove-paper-draft`, { method: "POST" }); },
  save(sheet) { return request("/field_worksheets/paper-sheet", { method: "POST", body: JSON.stringify(sheet) }); },
  sendDrafts(ids, paperFileId, confirmClientSignature = false) {
    return request("/field_worksheets/paper-send", { method: "POST", body: JSON.stringify({ ids, ...(paperFileId ? { paper_file_id: paperFileId } : {}), ...(confirmClientSignature ? { confirm_client_signature: true } : {}) }) });
  }
};

export const dailyTimesheets = {
  list() { return request("/daily_timesheets"); },
  create(payload) { return request("/daily_timesheets", { method: "POST", body: JSON.stringify(payload) }); },
  update(id, payload) { return request(`/daily_timesheets/${id}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  submit(id) { return request(`/daily_timesheets/${id}/submit`, { method: "POST", body: JSON.stringify({}) }); },
  review(id, decision, comment = "") { return request(`/daily_timesheets/${id}/review`, { method: "POST", body: JSON.stringify({ decision, comment }) }); }
};

// Monthly Timesheet: hours-only consolidation of Supervisor-approved Daily Time
// Sheets. No call here ever sends or receives a rate, amount or cost.
export const monthlyTimesheets = {
  list() { return request("/monthly_timesheets"); },
  get(id) { return request(`/monthly_timesheets/${encodeURIComponent(id)}`); },
  create(payload) { return request("/monthly_timesheets", { method: "POST", body: JSON.stringify(payload) }); },
  update(id, payload) { return request(`/monthly_timesheets/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  build(id) { return request(`/monthly_timesheets/${encodeURIComponent(id)}/build`, { method: "POST", body: JSON.stringify({}) }); },
  acknowledge(id, keys, note) { return request(`/monthly_timesheets/${encodeURIComponent(id)}/acknowledge`, { method: "POST", body: JSON.stringify({ keys, note }) }); },
  submit(id) { return request(`/monthly_timesheets/${encodeURIComponent(id)}/submit`, { method: "POST", body: JSON.stringify({}) }); },
  review(id, decision, comment = "") { return request(`/monthly_timesheets/${encodeURIComponent(id)}/review`, { method: "POST", body: JSON.stringify({ decision, comment }) }); },
  cancel(id, reason) { return request(`/monthly_timesheets/${encodeURIComponent(id)}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }); },
  reconcile(id) { return request(`/monthly_timesheets/${encodeURIComponent(id)}/reconcile`, { method: "POST", body: JSON.stringify({ confirm: true }) }); }
};

export const contractorLogs = {
  list() { return request("/contractor_log_sheets"); },
  create(payload) { return request("/contractor_log_sheets", { method: "POST", body: JSON.stringify(payload) }); },
  update(id, payload) { return request(`/contractor_log_sheets/${id}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  submit(id) { return request(`/contractor_log_sheets/${id}/submit`, { method: "POST", body: JSON.stringify({}) }); },
  review(id, decision, comment = "") { return request(`/contractor_log_sheets/${id}/review`, { method: "POST", body: JSON.stringify({ decision, comment }) }); }
};

// BLOCKED ON THE CONTROLLED-RATES WORK. The kiosk endpoint still requires an
// hourly_rate on every entry. The value below is the pre-existing placeholder that
// used to be hard-coded in the Kiosk page. It is NOT an approved rate, policy or
// default, nothing displays it, and it is isolated here so the controlled-rates
// change can delete this one constant and the `hourly_rate` line in submit().
const UNAPPROVED_INTERIM_KIOSK_RATE = 45;

export const kiosk = {
  roster(dispatchId) { return request(`/kiosk/dispatch_cards/${dispatchId}/roster`); },
  submit(dispatchId, payload) {
    const entries = (payload.entries || []).map((entry) => ({ hourly_rate: UNAPPROVED_INTERIM_KIOSK_RATE, ...entry }));
    return request(`/kiosk/dispatch_cards/${dispatchId}/timesheets`, { method: "POST", body: JSON.stringify({ ...payload, entries }) });
  },
  // Supervisor review queue (Admin/Operations may read it, only a Supervisor can decide).
  reviewQueue(status = "pending_review") {
    return request(`/timesheets/kiosk-review?status=${encodeURIComponent(status)}`);
  },
  review(timesheetId, decision, comment = "") {
    return request(`/timesheets/${encodeURIComponent(timesheetId)}/review`, { method: "POST", body: JSON.stringify({ decision, comment }) });
  }
};

// Attendance (QR badge + six-digit PIN). Contract: orac-backend/src/attendance/routes.js + schemas.js.
// Clock bodies carry exactly { badge_token | staff_id, pin, client_event_id } plus the chosen Job Card. They are
// never queued, cached or stored. identifyWorker is the Supervisor kiosk's read-only "check worker" (no PIN).
export const attendance = {
  status() { return request("/attendance/status"); },
  clockIn(payload) { return request("/attendance/clock-in", { method: "POST", body: JSON.stringify(payload) }); },
  clockOut(payload) { return request("/attendance/clock-out", { method: "POST", body: JSON.stringify(payload) }); },
  identifyWorker(payload) { return request("/attendance/kiosk/identify", { method: "POST", body: JSON.stringify(payload) }); }
};

export const notifications = {
  list() {
    return request("/notifications");
  },
  markRead(id) {
    return request(`/notifications/${id}/read`, { method: "POST" });
  },
  markAllRead() {
    return request("/notifications/read-all", { method: "POST" });
  }
};

export function getStaffIdCard(id) {
  return request(`/document-data/staff-id-card/${encodeURIComponent(id)}`);
}

export async function openDocument(type, id) {
  // Printable documents require the Bearer token â€” a plain window.open()
  // to a protected URL will 401.
  const res = await fetch(`${BASE}/document-data/${type}/${id}`, {
    headers: { Authorization: `Bearer ${getToken()}` }
  });
  if (!res.ok) throw new Error(`Could not load document (${res.status})`);
  const body = await res.json();
  return body.data;
}

// --- Phase 17b additions -----------------------------------------------------
// Verified against src/router.js and src/schemas.js (StockMovementSchema,
// CreateStockItemSchema, AdminCompanyProfileSchema, ClientSubmitPoSchema).

export const inventory = {
  listStockItems() {
    return request("/inventory/stock_items");
  },
  createStockItem(payload) {
    return request("/inventory/stock_items", { method: "POST", body: JSON.stringify(payload) });
  },
  updateStockItem(id, payload) {
    return request(`/inventory/stock_items/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
  },
  recordMovement(payload) {
    // payload: { stock_item_id, movement_type: "in"|"out"|"adjustment", quantity, reason, reference_type?, reference_id?,
    //            source_document_ref? (required with a supplier receipt), idempotency_key?, override_negative? }
    return request("/inventory/movements", { method: "POST", body: JSON.stringify(payload) });
  },
  lowStockReport() {
    return request("/inventory/reports/low-stock");
  },
  // Read-only: each item's stored balance vs what its ledger adds up to, plus
  // every rule-breaking movement. Never changes stock.
  reconciliation(stockItemId) {
    const query = stockItemId ? `?stock_item_id=${encodeURIComponent(stockItemId)}` : "";
    return request(`/inventory/reconciliation${query}`);
  },
  // Full ledger (optionally filtered) and one item's history, newest first.
  listMovements(stockItemId) {
    const query = stockItemId ? `?stock_item_id=${encodeURIComponent(stockItemId)}` : "";
    return request(`/inventory/movements${query}`);
  },
  itemMovements(id) {
    // Returns { stock_item, movements } — an object shape, not a bare array,
    // so this intentionally is not added to UAT_EMPTY_ARRAY_PATH_PREFIXES above.
    return request(`/inventory/stock_items/${id}/movements`);
  },
  listSuppliers() {
    return request("/inventory/suppliers");
  },
  createSupplier(payload) {
    return request("/inventory/suppliers", { method: "POST", body: JSON.stringify(payload) });
  },
  updateSupplier(id, payload) {
    return request(`/inventory/suppliers/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
  }
};

export const reports = {
  get(name) {
    // name: "pipeline" | "po-compliance" | "dispatch" | "worksheets" | "invoice-ready" | "variance"
    return request(`/reports/${name}`);
  },
  // Finance payroll: certified Worksheet hours per technician for one YYYY-MM.
  technicianPayroll(month) {
    return request(`/reports/technician-payroll?month=${encodeURIComponent(month)}`);
  },
  previewPayslipImport(batch) {
    return request("/imports/payslips/preview", { method: "POST", body: JSON.stringify(batch) });
  },
  savePayslipImport(batch, previewHash) {
    return request("/imports/payslips", {
      method: "POST", body: JSON.stringify({ batch, preview_hash: previewHash })
    });
  },
  listPayslipImports() {
    return request("/imports/payslips");
  },
  getPayslipImport(id) {
    return request("/imports/payslips/" + encodeURIComponent(id));
  },
  approvePayslipImport(id, reviewedHash) {
    return request("/imports/payslips/" + encodeURIComponent(id) + "/approve", {
      method: "POST", body: JSON.stringify({ reviewed_hash: reviewedHash })
    });
  },
  // Sage Pastel Payroll batch CSV (EmployeeCode/ID,Date,PayCode,Hours,ProjectCode).
  // reviewToken names the report the user was shown; notesConfirmed is sent only when they ticked the box.
  downloadPastelPayroll(month, { reviewToken, notesConfirmed = false } = {}) {
    const review = reviewToken ? `&review_token=${encodeURIComponent(reviewToken)}` : "";
    return downloadCsv(`/exports/pastel-payroll.csv?month=${encodeURIComponent(month)}${review}${notesConfirmed ? "&notes_confirmed=1" : ""}`);
  }
};

export const admin = {
  getCompanyProfile() {
    return request("/admin/company_profile");
  },
  updateCompanyProfile(payload) {
    return request("/admin/company_profile", { method: "PATCH", body: JSON.stringify(payload) });
  },
  createUser(payload) {
    return request("/admin/users", { method: "POST", body: JSON.stringify(payload) });
  },
  updateUser(id, payload) {
    return request(`/admin/users/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
  },
  createClient(payload) {
    return request("/admin/clients", { method: "POST", body: JSON.stringify(payload) });
  },
  updateClient(id, payload) {
    return request(`/admin/clients/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
  },
  // Client Directory > Sales access: who looks after each client. Admin and Management only;
  // the server checks every call (manageCommercialOwnership) and writes an audit entry.
  listSalesPeople() {
    return request("/admin/commercial-ownership/sales-people");
  },
  assignClientSalesAccess(payload) {
    return request("/admin/commercial-ownership/assign", { method: "POST", body: JSON.stringify(payload) });
  },
  createMineSite(payload) { return request("/admin/mine_sites", { method: "POST", body: JSON.stringify(payload) }); },
  updateMineSite(id, payload) { return request(`/admin/mine_sites/${id}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  createPlant(payload) { return request("/admin/plants", { method: "POST", body: JSON.stringify(payload) }); },
  updatePlant(id, payload) { return request(`/admin/plants/${id}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  createPlantSection(payload) { return request("/admin/plant_sections", { method: "POST", body: JSON.stringify(payload) }); },
  updatePlantSection(id, payload) { return request(`/admin/plant_sections/${id}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  createEquipmentTag(payload) { return request("/admin/equipment_tags", { method: "POST", body: JSON.stringify(payload) }); },
  updateEquipmentTag(id, payload) { return request(`/admin/equipment_tags/${id}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  createCatalogItem(payload) { return request("/admin/catalog_items", { method: "POST", body: JSON.stringify(payload) }); },
  updateCatalogItem(id, payload) { return request(`/admin/catalog_items/${id}`, { method: "PATCH", body: JSON.stringify(payload) }); },
  deactivateEntity(collection, id) { return request(`/admin/${collection}/${id}/deactivate`, { method: "POST" }); },
  reactivateEntity(collection, id) { return request(`/admin/${collection}/${id}/reactivate`, { method: "POST" }); },
  getStaffIdDuplicates() { return request("/admin/staff-id/duplicates"); },
  staffCardSettings(userId) { return request("/admin/users/" + encodeURIComponent(userId) + "/staff-id-card/settings"); },
  saveStaffCardSettings(userId, body) {
    return request("/admin/users/" + encodeURIComponent(userId) + "/staff-id-card/settings", { method: "PUT", body: JSON.stringify(body) });
  },
  verifyStaffCard(code) { return request("/admin/staff-id/verify", { method: "POST", body: JSON.stringify({ code }) }); },
  // A fresh Idempotency-Key per click: a dropped response and a retried click both carry the
  // SAME key, so the server records the issuance/reissue event exactly once either way.
  issueStaffIdCard(userId) {
    const key = globalThis.crypto?.randomUUID?.();
    return request(`/admin/users/${userId}/staff-id-card/issue`, {
      method: "POST",
      headers: key ? { "Idempotency-Key": key } : undefined
    });
  },
  reissueStaffIdCard(userId) {
    const key = globalThis.crypto?.randomUUID?.();
    return request(`/admin/users/${userId}/staff-id-card/reissue`, {
      method: "POST",
      headers: key ? { "Idempotency-Key": key } : undefined
    });
  }
};

export const totp = {
  issueTicket(userId) {
    return request("/auth/totp/enrollment/tickets", {
      method: "POST",
      body: JSON.stringify({ user_id: userId })
    });
  },
  resetFactor(userId) {
    return request("/auth/totp/factor/reset", {
      method: "POST",
      body: JSON.stringify({ user_id: userId })
    });
  },
  requestFactorReset(userId) {
    return request("/auth/totp/factor/reset/request", {
      method: "POST",
      body: JSON.stringify({ user_id: userId })
    });
  },
  approveFactorReset(userId, requestId) {
    return request("/auth/totp/factor/reset/approve", {
      method: "POST",
      body: JSON.stringify({ user_id: userId, request_id: requestId })
    });
  }
};

// Attach to the existing `quotes` export rather than redefining it.
quotes.submitClientPo = (id, po_reference, po_amount, extra = {}) => {
  return request(`/quotes/${id}/client-po`, {
    method: "POST",
    body: JSON.stringify({ po_reference, po_amount, ...extra })
  });
};

// --- Phase 6 additions --------------------------------------------------
auth.requestPasswordReset = (email) => { return request('/auth/request-password-reset', { method: 'POST', body: JSON.stringify({ email }) }); };
auth.resetPassword = (email, token, new_password) => { return request('/auth/reset-password', { method: 'POST', body: JSON.stringify({ email, token, new_password }) }); };
export const accessRequests = {
  submit(payload) { return request("/access-requests", { method: "POST", body: JSON.stringify(payload) }); },
  list() { return request("/access_requests"); },
  // approve(id, { role, client_id }). The Admin's chosen role is what the server uses.
  // The older positional form approve(id, role, client_id) is still accepted.
  approve(id, decision, legacyClientId) {
    const chosen = decision && typeof decision === "object" ? decision : { role: decision, client_id: legacyClientId };
    return request(`/access-requests/${id}/approve`, { method: "POST", body: JSON.stringify({ role: chosen.role, client_id: chosen.client_id }) });
  },
  reject(id, reason) { return request(`/access-requests/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }); },
  // One-time account setup handoff. The response is the only place the link exists.
  issueSetupLink(id) { return request(`/access-requests/${id}/setup-link`, { method: "POST" }); },
  emailSetupLink(id) { return request(`/access-requests/${id}/setup-email`, { method: "POST" }); }
};

export const leads = {
  create(payload) {
    return request("/leads", { method: "POST", body: JSON.stringify(payload) });
  }
};

async function downloadCsv(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const error = new Error(body.message || `Export failed (${res.status})`);
    if (body.code) error.code = body.code; // lets a page tell "changed under you" from a general failure
    throw error;
  }
  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") || "";
  const filename = /filename=([^;]+)/i.exec(disposition)?.[1]?.replace(/["']/g, "") || "orac-export.csv";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export const operationalData = {
  previewLeads(csv_content) {
    return request("/imports/leads/preview", { method: "POST", body: JSON.stringify({ csv_content }) });
  },
  commitLeads(csv_content) {
    return request("/imports/leads/commit", { method: "POST", body: JSON.stringify({ csv_content, confirmation: "IMPORT_LEADS" }) });
  },
  analytics(from, to) {
    return request(`/analytics/operational?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  },
  exportPastel() {
    return downloadCsv("/exports/pastel.csv");
  },
  exportPastelReviewQuotes() {
    return downloadCsv("/exports/pastel-review/quotes.csv");
  },
  exportPastelReviewInvoiceReady() {
    return downloadCsv("/exports/pastel-review/invoice-ready.csv");
  },
  exportPastelReviewOpenOrders(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== "all" && v !== false);
    const q = new URLSearchParams(entries).toString();
    return downloadCsv(`/exports/pastel-review/open-orders.csv${q ? `?${q}` : ""}`);
  }
};

export const financeOpenOrders = {
  list(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== "all" && v !== false);
    const q = new URLSearchParams(entries).toString();
    return request(`/finance/open-orders${q ? `?${q}` : ""}`);
  }
};

export const customerDeliveries = {
  list(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
    const q = new URLSearchParams(entries).toString();
    return request(`/customer-deliveries${q ? `?${q}` : ""}`);
  },
  create(payload) {
    return request("/customer-deliveries", { method: "POST", body: JSON.stringify(payload) });
  },
  verify(id, payload) {
    return request(`/customer-deliveries/${encodeURIComponent(id)}/verify`, { method: "POST", body: JSON.stringify(payload) });
  },
  attachProof(id, payload) {
    return request(`/customer-deliveries/${encodeURIComponent(id)}/attachments`, { method: "POST", body: JSON.stringify(payload) });
  },
  openAttachment(deliveryId, attachmentId, filename) {
    return downloadFile(
      `/customer-deliveries/${encodeURIComponent(deliveryId)}/attachments/${encodeURIComponent(attachmentId)}`,
      filename || `pod-evidence-${attachmentId}`
    );
  },
  correct(id, payload) {
    return request(`/customer-deliveries/${encodeURIComponent(id)}/correct`, { method: "POST", body: JSON.stringify(payload) });
  },
  voidDelivery(id, reason) {
    return request(`/customer-deliveries/${encodeURIComponent(id)}/void`, { method: "POST", body: JSON.stringify({ reason }) });
  }
};

export const rateBooks = {
  list(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== "all");
    const q = new URLSearchParams(entries).toString();
    return request(`/rate-books${q ? `?${q}` : ""}`);
  },
  resolve(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
    const q = new URLSearchParams(entries).toString();
    return request(`/rate-books/resolve${q ? `?${q}` : ""}`);
  },
  policyVerification() {
    return request("/rate-books/policy-verification");
  },
  createDraft(payload) {
    return request("/rate-books", { method: "POST", body: JSON.stringify(payload) });
  },
  // Reads a CSV price list and returns what would be saved. Nothing is stored.
  previewPriceList(csvContent) {
    return request("/rate-books/import-preview", { method: "POST", body: JSON.stringify({ csv_content: csvContent }) });
  },
  review(id, notes = "") {
    return request(`/rate-books/${encodeURIComponent(id)}/review`, { method: "POST", body: JSON.stringify({ notes }) });
  },
  publish(id, notes = "") {
    return request(`/rate-books/${encodeURIComponent(id)}/publish`, { method: "POST", body: JSON.stringify({ notes }) });
  }
};

export const pastelBatches = {
  check(payload) {
    // Read-only verification of the proposed batch. No document is written.
    return request("/pastel-batches/check", {
      method: "POST", body: JSON.stringify(payload)
    });
  },
  overview(mode) {
    return request(mode ? "/pastel-batches?mode=" + encodeURIComponent(mode) : "/pastel-batches");
  },
  updateMappings(payload) {
    return request("/pastel-batches/mappings", { method: "PATCH", body: JSON.stringify(payload) });
  },
  createBatch(payload) {
    return request("/pastel-batches", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },
  downloadExport(id) {
    return downloadCsv(`/pastel-batches/${encodeURIComponent(id)}/export`);
  },
  reconcile(id, payload) {
    return request(`/pastel-batches/${encodeURIComponent(id)}/reconcile`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
  }
};

export const documents = {
  listPayslipDeliveries() {
    return request("/payroll/payslip-deliveries");
  },
  reconcilePayslipDelivery(id, outcome, providerReference) {
    return request("/payroll/payslip-deliveries/" + encodeURIComponent(id) + "/reconcile", {
      method: "POST", body: JSON.stringify({ outcome, provider_reference: providerReference })
    });
  },
  payslipEmailStatus() {
    return request("/payroll/my-payslips/email");
  },
  requestPayslipEmailCode() {
    return request("/payroll/my-payslips/email/request", { method: "POST", body: "{}" });
  },
  verifyPayslipEmailCode(code) {
    return request("/payroll/my-payslips/email/verify", { method: "POST", body: JSON.stringify({ code }) });
  },
  sendOwnPayslipEmail(id) {
    return request("/payroll/my-payslips/" + encodeURIComponent(id) + "/email", { method: "POST", body: "{}" });
  },
  listOwnPayslips() {
    return request("/payroll/my-payslips");
  },
  issueOwnPayslip(id) {
    return request("/payroll/my-payslips/" + encodeURIComponent(id) + "/issue", {
      method: "POST", body: "{}"
    });
  },
  getOwnPayslipPassword(id) {
    return request("/payroll/my-payslips/" + encodeURIComponent(id) + "/password");
  },
  downloadOwnPayslip(id) {
    return downloadFile("/documents/payslips/" + encodeURIComponent(id) + ".pdf", "payslip.pdf");
  },
  download(type, id, { password } = {}) {
    const paths = {
      quotes: `/documents/quotes/${id}.pdf`,
      dispatch_cards: `/documents/job-cards/${id}.pdf`,
      field_worksheets: `/documents/worksheets/${id}.pdf`,
      invoices: `/documents/invoices/${id}.pdf`,
      purchase_orders: `/documents/purchase-orders/${id}.pdf`,
      invoice_readiness_pack: `/documents/invoice-readiness-pack/${id}.pdf`,
      invoice_previews: `/documents/invoice-previews/${id}.pdf`,
      invoice_packs: `/documents/invoice-packs/${id}.pdf`,
      order_acknowledgments: `/documents/order-acknowledgments/${id}.pdf`,
      delivery_notes: `/documents/delivery-notes/${id}.pdf`,
      client_statements: `/documents/client-statements/${id}.pdf`,
      payment_receipts: `/documents/payment-receipts/${id}.pdf`,
      credit_notes: `/documents/credit-notes/${id}.pdf`,
      procurement_requisitions: `/documents/procurement-requisitions/${id}.pdf`,
      supplier_pos: `/documents/supplier-pos/${id}.pdf`,
      goods_received_notes: `/documents/goods-received-notes/${id}.pdf`,
      store_issue_vouchers: `/documents/store-issue-vouchers/${id}.pdf`,
      vehicle_dispatches: `/documents/vehicle-dispatches/${id}.pdf`,
      maintenance_requests: `/documents/maintenance-requests/${id}.pdf`,
      ppe_checklists: `/documents/ppe-checklists/${id}.pdf`,
      toolbox_talks: `/documents/toolbox-talks/${id}.pdf`,
      jsa_records: `/documents/jsa-records/${id}.pdf`,
      quality_inspections: `/documents/quality-inspections/${id}.pdf`,
      hse_incidents: `/documents/hse-incidents/${id}.pdf`,
      artisan_compliance: `/documents/artisan-compliance/${id}.pdf`,
      leave_requests: `/documents/leave-requests/${id}.pdf`
    };
    if (!paths[type]) throw new Error("Unsupported document type.");
    const specialistTypes = new Set([
      "procurement_requisitions",
      "supplier_pos",
      "goods_received_notes",
      "store_issue_vouchers",
      "vehicle_dispatches",
      "maintenance_requests",
      "ppe_checklists",
      "toolbox_talks",
      "jsa_records",
      "quality_inspections",
      "hse_incidents",
      "artisan_compliance",
      "leave_requests"
    ]);
    const usePassword = password && !specialistTypes.has(type);
    const url = usePassword ? `${paths[type]}?password=${encodeURIComponent(password)}` : paths[type];
    return downloadFile(url, `${type}-${id}${usePassword ? "-protected" : ""}.pdf`);
  },
  fleetCompliancePdf(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== "all");
    const q = new URLSearchParams(entries).toString();
    return downloadFile(`/documents/fleet-compliance-report.pdf${q ? `?${q}` : ""}`, "fleet-compliance-report.pdf");
  },
  financeSchedulePdf(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== "all" && v !== false);
    const q = new URLSearchParams(entries).toString();
    return downloadFile(`/documents/finance-schedule.pdf${q ? `?${q}` : ""}`, "finance-schedule.pdf");
  },
  // Admin/Operations client period pack. Filters: client (required), from/to
  // (required), plus optional site, technician, task (dispatch) and kiosk time.
  periodPackPdf({ client_id, from, to, site, technician_id, dispatch_id, include_kiosk } = {}) {
    const params = new URLSearchParams();
    params.set("client_id", client_id || "");
    params.set("from", from || "");
    params.set("to", to || "");
    if (site) params.set("site", site);
    if (technician_id) params.set("technician_id", technician_id);
    if (dispatch_id) params.set("dispatch_id", dispatch_id);
    if (include_kiosk) params.set("include_kiosk", "true");
    return downloadFile(`/documents/timesheets/period-pack.pdf?${params.toString()}`, "period-pack.pdf");
  }
};

async function downloadFile(path, fallbackName) {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const filename = /filename=([^;]+)/i.exec(res.headers.get("content-disposition") || "")?.[1]?.replace(/["']/g, "") || fallbackName;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
}

// --- Client Service Requests -------------------------------------------------
// Client Viewer request -> Sales/Operations triage -> one explicit lead.
// The server derives client, creator, status, triager and lead linkage; none of
// those are ever sent from here. create() copies only the fields below.
export const serviceRequests = {
  create({ title, service_need, urgency, mine_site_id, equipment_tag_id, requested_date, requested_items, other_location } = {}) {
    const body = { title, service_need, urgency };
    if (mine_site_id) body.mine_site_id = mine_site_id;
    if (equipment_tag_id) body.equipment_tag_id = equipment_tag_id;
    if (requested_date) body.requested_date = requested_date;
    if (requested_items?.length) body.requested_items = requested_items;
    if (other_location) body.other_location = other_location;
    return request("/service-requests", { method: "POST", body: JSON.stringify(body) });
  },
  mine() {
    return request("/service-requests/mine");
  },
  locations() {
    return request("/service-requests/locations");
  },
  triage(status, technical = false) {
    const query = [status && "status=" + encodeURIComponent(status), technical && "type=survey"].filter(Boolean).join("&");
    return request("/service-requests/triage" + (query ? "?" + query : ""));
  },
  triageDecision(id, decision, note) {
    const body = { decision };
    if (typeof note === "string" && note.trim()) body.note = note.trim();
    return request(`/service-requests/${encodeURIComponent(id)}/triage`, { method: "POST", body: JSON.stringify(body) });
  },
  convertToLead(id) {
    return request(`/service-requests/${encodeURIComponent(id)}/convert-lead`, { method: "POST", body: JSON.stringify({}) });
  }
};

// --- Internal Work Requests (staff to staff coordination) ---------------------
// Dedicated endpoints only. The server derives the sender, role, client, status,
// assignee, history and timestamps and validates every pairing and action; none
// of those are ever sent from here. Bodies are built from fixed whitelists
// because the server schemas are strict. request() unwraps { success, data }.
const internalRequestBase = "/internal-work-requests";
const internalRequestListPath = (name, status) =>
  `${internalRequestBase}/${name}${status ? `?status=${encodeURIComponent(status)}` : ""}`;

export const internalWorkRequests = {
  options() {
    return request(`${internalRequestBase}/options`);
  },
  outbox(status) {
    return request(internalRequestListPath("outbox", status));
  },
  followUp(id,day,revision) {
    return request(`${internalRequestBase}/${encodeURIComponent(id)}/follow-up`, { method: "POST", body: JSON.stringify({ day, revision }) });
  },
  inbox(status,queue) {
    const path=internalRequestListPath("inbox",status);
    return request(queue && queue!=="all" ? path+(status?"&":"?")+"queue="+encodeURIComponent(queue) : path);
  },
  detail(id) {
    return request(`${internalRequestBase}/${encodeURIComponent(id)}`);
  },
  create({ request_type, subject, description, priority, recipient_role, office_id, related_entity_type, related_entity_id, payload } = {}) {
    const body = { request_type, subject, description };
    if (payload) body.payload = payload;
    if (priority) body.priority = priority;
    if (recipient_role) body.recipient_role = recipient_role;
    if (office_id !== undefined && office_id !== "") body.office_id = office_id;
    if (related_entity_type && related_entity_id) {
      body.related_entity_type = related_entity_type;
      body.related_entity_id = related_entity_id;
    }
    return request(internalRequestBase, { method: "POST", body: JSON.stringify(body) });
  },
  acknowledge(id) {
    return request(`${internalRequestBase}/${encodeURIComponent(id)}/acknowledge`, { method: "POST", body: JSON.stringify({}) });
  },
  approveTechnician(id) {
    return request(`${internalRequestBase}/${encodeURIComponent(id)}/approve-technician`, { method: "POST", body: JSON.stringify({}) });
  },
  transition(id, action, note) {
    const body = { action };
    if (typeof note === "string" && note.trim()) body.note = note.trim();
    return request(`${internalRequestBase}/${encodeURIComponent(id)}/transition`, { method: "POST", body: JSON.stringify(body) });
  }
};

// --- Contracts & preventative maintenance (pilot) ----------------------------
// Explicit endpoints only: there is no delete and no generic collection route.
// request() already unwraps { success, data }, so these resolve to the record
// or array itself. Server-owned fields (id, contract_number, creator, timestamps)
// are never sent.
export const contracts = {
  list() {
    return request("/contracts");
  },
  create(payload) {
    return request("/contracts", { method: "POST", body: JSON.stringify(payload) });
  },
  update(id, payload) {
    return request(`/contracts/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) });
  }
};

export const maintenanceSchedules = {
  list() {
    return request("/maintenance-schedules");
  },
  create(payload) {
    return request("/maintenance-schedules", { method: "POST", body: JSON.stringify(payload) });
  },
  update(id, payload) {
    return request(`/maintenance-schedules/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) });
  }
};

// Timesheet workflow packet (contract steps 3-9). Every endpoint is flag-guarded on the server and
// answers 409 FEATURE_DISABLED until its flag is on. No rate field is ever sent or received here
// except hours in the variance read. Client identity always comes from the signed-in account.
export const timesheetWorkflow = {
  clientReturn(id, reason) { return request(`/field_worksheets/${encodeURIComponent(id)}/client-return`, { method: "POST", body: JSON.stringify({ reason }) }); },
  batchConfirm(ids, { signer_name, signer_role }) { return request("/field_worksheets/batch-confirm", { method: "POST", body: JSON.stringify({ ids, signer_name, signer_role, acknowledgement: true }) }); },
  getPolicy() { return request("/timesheet-policy"); },
  updatePolicy(patch) { return request("/timesheet-policy", { method: "PATCH", body: JSON.stringify(patch) }); },
  listAuthorities() { return request("/timesheet-authorities"); },
  createAuthority(body) { return request("/timesheet-authorities", { method: "POST", body: JSON.stringify(body) }); },
  revokeAuthority(id) { return request(`/timesheet-authorities/${encodeURIComponent(id)}/revoke`, { method: "POST", body: "{}" }); },
  setClientCutover(clientId, timesheet_cutover_date) { return request(`/clients/${encodeURIComponent(clientId)}/timesheet-cutover`, { method: "PATCH", body: JSON.stringify({ timesheet_cutover_date }) }); },
  capturePaper(body) { return request("/field_worksheets/paper-capture", { method: "POST", body: JSON.stringify(body) }); },
  logCustody(body) { return request("/timesheet-paper-custody", { method: "POST", body: JSON.stringify(body) }); },
  rateFreeList() { return request("/timesheets/rate-free"); },
  paperSampling(month) { return request(`/timesheets/paper-sampling?month=${encodeURIComponent(month)}`); },
  runReminders() { return request("/timesheets/reminders/run", { method: "POST", body: "{}" }); },
  variance(dispatchId) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/invoice-variance`); },
  requestOverride(dispatchId, body) { return request(`/dispatch_cards/${encodeURIComponent(dispatchId)}/variance-override`, { method: "POST", body: JSON.stringify(body) }); },
  approveOverride(id) { return request(`/variance-overrides/${encodeURIComponent(id)}/approve`, { method: "POST", body: "{}" }); },
  resolvePostInvoice(id, note) { return request(`/field_worksheets/${encodeURIComponent(id)}/resolve-post-invoice`, { method: "POST", body: JSON.stringify({ note }) }); }
};

// Bulk import of Clients and Catalog items from CSV text (see src/pages/ImporterPage.jsx).
// Every call goes through the shared request helper and the same { success, data } contract.
// template returns { filename, csv_content }: the CSV header row for that entity.
export const imports = {
  preview(entity, csvContent) { return request(`/imports/${encodeURIComponent(entity)}/preview`, { method: "POST", body: JSON.stringify({ csv_content: csvContent }) }); },
  commit(entity, body) { return request(`/imports/${encodeURIComponent(entity)}/commit`, { method: "POST", body: JSON.stringify(body) }); },
  list() { return request("/imports"); },
  get(id) { return request(`/imports/${encodeURIComponent(id)}`); },
  template(entity) { return request(`/imports/${encodeURIComponent(entity)}/template`); }
};


// Subsystem 3: Supply Chain & Procurement client
export const procurement = {
  listRequests() {
    return request("/procurement/requests");
  },
  createRequest(payload) {
    return request("/procurement/requests", { method: "POST", body: JSON.stringify(payload) });
  },
  approveRequest(id, action, comments = "") {
    return request(`/procurement/requests/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: JSON.stringify({ action, comments })
    });
  },
  listSupplierPos() {
    return request("/procurement/supplier-pos");
  },
  createSupplierPo(payload) {
    return request("/procurement/supplier-pos", { method: "POST", body: JSON.stringify(payload) });
  },
  listGrns() {
    return request("/procurement/grns");
  },
  receiveGrn(payload) {
    return request("/procurement/grns", { method: "POST", body: JSON.stringify(payload) });
  },
  listStoreIssueVouchers() {
    return request("/procurement/store-issue-vouchers");
  },
  issueStoreVoucher(payload) {
    return request("/procurement/store-issue-vouchers", { method: "POST", body: JSON.stringify(payload) });
  },
  threeWayMatch(payload) {
    return request("/procurement/three-way-match", { method: "POST", body: JSON.stringify(payload) });
  },
  getSummary() {
    return request("/procurement/summary");
  }
};

// Subsystem 4: Fleet & Logistics client
export const fleet = {
  listVehicles() {
    return request("/fleet/vehicles");
  },
  createVehicle(payload) {
    return request("/fleet/vehicles", { method: "POST", body: JSON.stringify(payload) });
  },
  dispatchVehicle(payload) {
    return request("/fleet/dispatches", { method: "POST", body: JSON.stringify(payload) });
  },
  returnVehicle(id, payload) {
    return request(`/fleet/dispatches/${encodeURIComponent(id)}/return`, { method: "POST", body: JSON.stringify(payload) });
  },
  logFuel(payload) {
    return request("/fleet/fuel-logs", { method: "POST", body: JSON.stringify(payload) });
  },
  getSummary() {
    return request("/fleet/summary");
  }
};

// Subsystem 5: HSE Compliance client
export const hse = {
  recordPreDispatchPpe(payload) {
    return request("/hse/ppe-checklists", { method: "POST", body: JSON.stringify(payload) });
  },
  listPpeChecklists() {
    return request("/hse/ppe-checklists");
  },
  createToolboxTalk(payload) {
    return request("/hse/toolbox-talks", { method: "POST", body: JSON.stringify(payload) });
  },
  listToolboxTalks() {
    return request("/hse/toolbox-talks");
  },
  reportIncident(payload) {
    return request("/hse/incidents", { method: "POST", body: JSON.stringify(payload) });
  },
  listIncidents() {
    return request("/hse/incidents");
  },
  getSummary() {
    return request("/hse/summary");
  }
};

// Subsystem 6: HR Artisan Vault & Mine Inductions client
export const artisans = {
  createQualification(payload) {
    return request("/artisans/qualifications", { method: "POST", body: JSON.stringify(payload) });
  },
  listQualifications(params = {}) {
    const q = new URLSearchParams(params).toString();
    return request(`/artisans/qualifications${q ? `?${q}` : ""}`);
  },
  recordInduction(payload) {
    return request("/artisans/inductions", { method: "POST", body: JSON.stringify(payload) });
  },
  listInductions(params = {}) {
    const q = new URLSearchParams(params).toString();
    return request(`/artisans/inductions${q ? `?${q}` : ""}`);
  },
  verifyDispatchGate(payload) {
    return request("/artisans/verify-dispatch-gate", { method: "POST", body: JSON.stringify(payload) });
  },
  getSummary() {
    return request("/artisans/summary");
  }
};

export const internalMeetings = {
  list: () => request("/internal-meetings"),
  attendees: () => request("/internal-meetings/attendees"),
  book: (body) => request("/internal-meetings", { method: "POST", body: JSON.stringify(body) }),
  cancel: (id) => request("/internal-meetings/" + encodeURIComponent(id) + "/cancel", { method: "POST" }),
  room: (id) => request("/internal-meetings/" + encodeURIComponent(id) + "/room")
};

// Virtual Surveys
export const surveys = {
  bookSurvey(payload) {
    return request("/surveys/book", { method: "POST", body: JSON.stringify(payload) });
  },
  listSurveys(params = {}) {
    const q = new URLSearchParams(params).toString();
    return request(`/surveys${q ? `?${q}` : ""}`);
  },
  getMeetingAccess(id) {
    return request(`/surveys/${encodeURIComponent(id)}/room`);
  },
  completeSurvey(id, payload) {
    return request(`/surveys/${encodeURIComponent(id)}/notes`, { method: "POST", body: JSON.stringify(payload) });
  },
  getSummary() {
    return request("/surveys/summary");
  }
};

// Subsystem 11: Client Feedback & NPS client
export const feedback = {
  submitFeedback(payload) {
    return request("/feedback", { method: "POST", body: JSON.stringify(payload) });
  },
  listFeedbacks(params = {}) {
    const q = new URLSearchParams(params).toString();
    return request(`/feedback${q ? `?${q}` : ""}`);
  },
  resolveTriage(id, payload) {
    return request(`/feedback/${encodeURIComponent(id)}/triage`, { method: "POST", body: JSON.stringify(payload) });
  },
  getSummary() {
    return request("/feedback/summary");
  },
  getQbrDeck() {
    return request("/reports/qbr-deck");
  }
};

// Subsystem 8: Universal QR Optical Engine client
export const qr = {
  generateToken(payload) {
    return request("/qr/generate", { method: "POST", body: JSON.stringify(payload) });
  }
};

// Subsystem 12: Plant IoT Telemetry client
export const telemetry = {
  ingest(payload) {
    return request("/telemetry/ingest", { method: "POST", body: JSON.stringify(payload) });
  },
  getEquipmentTelemetry(tagId) {
    return request(`/telemetry/equipment/${encodeURIComponent(tagId)}`);
  },
  listAlerts(params = {}) {
    const q = new URLSearchParams(params).toString();
    return request(`/telemetry/alerts${q ? `?${q}` : ""}`);
  },
  resolveAlert(id, payload) {
    return request(`/telemetry/alerts/${encodeURIComponent(id)}/resolve`, { method: "POST", body: JSON.stringify(payload) });
  },
  getSummary() {
    return request("/telemetry/summary");
  }
};

// Subsystem 13: Offline Sync Engine client
export const sync = {
  batch(payload) {
    return request("/sync/batch", { method: "POST", body: JSON.stringify(payload) });
  },
  getJournal(params = {}) {
    const q = new URLSearchParams(params).toString();
    return request(`/sync/journal${q ? `?${q}` : ""}`);
  },
  resolveConflict(id, payload) {
    return request(`/sync/conflicts/${encodeURIComponent(id)}/resolve`, { method: "POST", body: JSON.stringify(payload) });
  }
};

// Subsystem 14: Communication & Evidence Engine client (Gap 19)
export const communications = {
  getTemplates() { return request("/communications/templates"); },
  getTemplate(name) { return request(`/communications/templates/${encodeURIComponent(name)}`); },
  preview(payload) { return request("/communications/preview", { method: "POST", body: JSON.stringify(payload) }); },
  getTimeline(entityType, entityId) { return request(`/communications/timeline/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`); },
  recordEvidence(payload) { return request("/communications/evidence", { method: "POST", body: JSON.stringify(payload) }); },
  recordExternalSend(payload) { return request("/communications/record-external-send", { method: "POST", body: JSON.stringify(payload) }); },
  quotationRecipients(quoteId) { return request("/communications/quotation-recipients/" + encodeURIComponent(quoteId)); },
  sendQuotationPdf(payload) { return request("/communications/send-quotation-pdf", { method: "POST", body: JSON.stringify(payload) }); },
  resolveQuotationSend(payload) { return request("/communications/quotation-pdf-recovery", { method: "POST", body: JSON.stringify(payload) }); },
  getDigest(params = {}) {
    const q = new URLSearchParams(params).toString();
    return request(`/communications/digest${q ? `?${q}` : ""}`);
  }
};

// Role-scoped attendance credential management, history, Supervisor review, and Timesheet evidence.
export const attendancePortal = {
  dispatches() { return request("/attendance/dispatches"); },
  technicians() { return request("/attendance/technicians"); },
  events(params = {}) {
    const entries = Object.entries(params).filter(([, v]) => Boolean(v));
    const q = new URLSearchParams(entries).toString();
    return request(`/attendance/events${q ? `?${q}` : ""}`);
  },
  reviewEvent(eventId, payload) {
    return request(`/attendance/events/${encodeURIComponent(eventId)}/review`, { method: "POST", body: JSON.stringify(payload) });
  },
  listBadges(technicianId = "") {
    const q = technicianId ? `?technician_id=${encodeURIComponent(technicianId)}` : "";
    return request(`/attendance/badges${q}`);
  },
  issueBadge(payload) { return request("/attendance/badges", { method: "POST", body: JSON.stringify(payload) }); },
  withdrawBadge(badgeId, reason) {
    return request(`/attendance/badges/${encodeURIComponent(badgeId)}/withdraw`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  pinStatus() { return request("/attendance/pin/status"); },
  setPin(payload) { return request("/attendance/pin", { method: "POST", body: JSON.stringify(payload) }); },
  clearPin(technicianId, reason) {
    return request(`/attendance/technicians/${encodeURIComponent(technicianId)}/pin/clear`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  timesheetEvidence(params = {}) {
    const entries = Object.entries({
      dispatch_card_id: params.dispatchCardId || params.dispatch_card_id || "",
      work_date: params.workDate || params.work_date || "",
      technician_id: params.technicianId || params.technician_id || ""
    }).filter(([, v]) => Boolean(v));
    const q = new URLSearchParams(entries).toString();
    return request(`/attendance/timesheet-evidence${q ? `?${q}` : ""}`);
  }
};

export { request };
