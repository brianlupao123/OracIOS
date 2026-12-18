// Acceptance checks for client invoice mail: captured draft + reply evidence. Pure; never sends.
export function assertVerificationSafe(env = process.env) {
  const live = env.ORAC_PAYSLIP_EMAIL_ENABLED === "true" || env.COMMUNICATIONS_DRY_RUN === "false" ||
    (env.SMTP_HOST && !/^(127\.0\.0\.1|localhost)$/.test(env.SMTP_HOST));
  if (live) throw new Error("Live sending must stay disabled while verifying.");
}

export function parseDraft(eml) {
  const [head, ...rest] = String(eml).split("\r\n\r\n");
  const headers = Object.fromEntries(head.replace(/\r\n[ \t]+/g, " ").split("\r\n").filter(Boolean).map((l) => { const i = l.indexOf(":"); return [l.slice(0, i).toLowerCase(), l.slice(i + 1).trim()]; }));
  const body = rest.join("\r\n\r\n");
  const boundary = /boundary="?([^";]+)"?/i.exec(headers["content-type"] || "")?.[1];
  const attachments = [];
  for (const part of boundary ? body.split("--" + boundary).slice(1) : []) {
    const [ph, ...pb] = part.replace(/^\r\n/, "").split("\r\n\r\n");
    const name = /filename="?([^";\r\n]+)"?/i.exec(ph)?.[1];
    if (name) attachments.push({ filename: name, content: Buffer.from(pb.join("\r\n\r\n").replace(/\s+/g, ""), "base64") });
  }
  return { headers, attachments, text: body };
}

export function draftProblems(eml, { invoiceNumber, minAttachments = 2 }) {
  const out = [];
  const d = parseDraft(eml);
  if (!/^X-Unsent: 1/i.test(String(eml))) out.push("NOT_MARKED_UNSENT");
  if (d.headers.from || d.headers.to || d.headers.cc || d.headers.bcc) out.push("DRAFT_HAS_ADDRESSES");
  if (!String(d.headers.subject || "").includes(invoiceNumber)) out.push("SUBJECT_LACKS_INVOICE_NUMBER");
  if (d.attachments.length < minAttachments) out.push("ATTACHMENTS_MISSING");
  if (d.attachments.some((a) => !a.content.subarray(0, 5).equals(Buffer.from("%PDF-")))) out.push("ATTACHMENT_NOT_PDF");
  return out;
}

const norm = (v) => String(v || "").trim().toLowerCase();

// Mirrors recordClientEmailReply: only the client's saved contacts or its active Client Viewer users count.
export function senderRecognised(db, clientId, sender) {
  const client = (db.clients || []).find((c) => c.id === clientId);
  const approved = [client?.contact_email, client?.email, ...(db.users || [])
    .filter((u) => u.role === "Client Viewer" && u.client_id === clientId && u.is_active !== false).map((u) => u.email)].map(norm).filter(Boolean);
  return approved.includes(norm(sender));
}

// Fail closed: an unknown sender, a missing invoice reference, or an unclear decision is never auto-accepted.
export function replyEvidence(db, { clientId, sender, subject, body, invoiceNumber }) {
  if (!senderRecognised(db, clientId, sender)) return { accepted: false, code: "CLIENT_SENDER_UNRECOGNIZED", evidence: null };
  const text = `${subject}\n${body}`;
  if (!text.includes(invoiceNumber)) return { accepted: false, code: "INVOICE_REFERENCE_MISSING", evidence: null };
  const yes = /\b(accept|accepted|approved|agree|agreed)\b/i.test(text), no = /\b(reject|rejected|dispute|disputed|decline|declined)\b/i.test(text);
  if (yes === no) return { accepted: false, code: "DECISION_UNCLEAR", evidence: null };
  return { accepted: true, code: null, evidence: { invoice_number: invoiceNumber, decision: yes ? "accepted" : "rejected", sender: norm(sender) } };
}
