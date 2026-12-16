/**
 * Communication Transport Service (Batch 3)
 *
 * Implements the outbound email transport configuration path for ORAC.
 * Supports:
 *   1. Strict recipient allowlist gating (controlled test recipients during pilot).
 *   2. Dry-run mode by default (COMMUNICATIONS_DRY_RUN !== "false").
 *   3. Native SMTP transport using Node.js built-in node:net / node:tls (zero third-party dependencies).
 *   4. Clear credential configuration validation.
 *   5. Full auditability and secret redaction.
 */

import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";
import { holdsType } from "../fileContent.js";

/**
 * Normalizes email address for comparison (trimmed, lowercased).
 */
export function normalizeEmail(email) {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

/**
 * Returns the active set of permitted test recipients.
 * Fail closed: returns an empty list if CONTROLLED_RECIPIENT_ALLOWLIST is missing or empty.
 * No personal email addresses are ever hardcoded in application code.
 */
export function getAllowedRecipients() {
  const envAllowlist = process.env.CONTROLLED_RECIPIENT_ALLOWLIST;
  if (!envAllowlist || typeof envAllowlist !== "string") {
    return [];
  }
  const list = envAllowlist
    .split(",")
    .map(e => normalizeEmail(e))
    .filter(e => e && e !== "*");
  if (envAllowlist.includes("*") && list.length === 0) return [];
  return list;
}

/**
 * Checks whether an email recipient is permitted by the controlled pilot allowlist.
 */
export function isRecipientPermitted(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const allowed = getAllowedRecipients();
  return allowed.includes(normalized);
}

/**
 * Resolves current email transport runtime configuration without logging secrets.
 */
export function getTransportConfig(purpose = "general") {
  const host = process.env.SMTP_HOST || "";
  const port = Number(process.env.SMTP_PORT || (process.env.SMTP_SECURE === "true" ? 465 : 587));
  const secure = process.env.SMTP_SECURE === "true" || port === 465;
  const user = process.env.SMTP_USER || "";
  const pass = process.env.SMTP_PASS || "";
  const from = process.env.SMTP_FROM || process.env.EMAIL_FROM || user;
  const globalDryRun = process.env.COMMUNICATIONS_DRY_RUN !== "false";
  const payslipEnabled = process.env.ORAC_PAYSLIP_EMAIL_ENABLED === "true";
  const invoiceEmailEnabled = process.env.ORAC_INVOICE_EMAIL_ENABLED === "true";
  const resetEnabled = process.env.ORAC_PASSWORD_RESET_EMAIL_ENABLED === "true";
  const resetOverride = process.env.ORAC_PASSWORD_RESET_DRY_RUN_OVERRIDE === "true";
  let dryRun = globalDryRun;
  if (purpose === "protected-payslip" && payslipEnabled) dryRun = false;
  // Invoice emails require both the feature flag and an explicit global live-mail setting.
  // Enabling invoice email alone can never override the global dry-run default.
  if (purpose === "invoice-pack") dryRun = !invoiceEmailEnabled || globalDryRun;
  if (purpose === "quotation-pdf" && process.env.ORAC_QUOTATION_EMAIL_ENABLED !== undefined) {
    dryRun = process.env.ORAC_QUOTATION_EMAIL_ENABLED !== "true";
  }
  if (purpose === "password-reset") dryRun = !resetEnabled || (globalDryRun && !resetOverride);
  const isConfigured = Boolean(host && user && pass);

  return {
    host,
    port,
    secure,
    user,
    hasPassword: Boolean(pass),
    from,
    dryRun,
    isConfigured,
    invoiceEmailEnabled,
    allowedRecipients: getAllowedRecipients()
  };
}

/**
 * Builds an RFC 5322 compliant email message buffer.
 * Supports multipart/mixed for scoped PDF attachments.
 */
export function buildMimeMessage({ from, to, toName, subject, body, html, attachments = [], messageId: requestedMessageId }) {
  for (const [field, value] of Object.entries({ from, to, toName, subject })) {
    if (typeof value !== "string" || /[\r\n\0]/.test(value)) {
      throw Object.assign(new Error(`Invalid ${field} mail header`), { status: 400 });
    }
  }
  if (typeof body !== "string") {
    throw Object.assign(new Error("Invalid message body"), { status: 400 });
  }
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(from)) {
    throw Object.assign(new Error("SMTP_FROM must be a single bare email address"), { status: 400 });
  }
  if (requestedMessageId !== undefined &&
      (typeof requestedMessageId !== "string" || !/^<[0-9a-f-]{36}@orac\.system>$/.test(requestedMessageId))) {
    throw Object.assign(new Error("Invalid mail message ID"), { status: 400 });
  }
  const messageId = requestedMessageId || `<${crypto.randomUUID()}@orac.system>`;
  const dateStr = new Date().toUTCString();
  const toHeader = toName ? `"${toName.replace(/"/g, "")}" <${to}>` : `<${to}>`;
  const fromHeader = `<${from}>`;

  const safeBody = body.replace(/\r?\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..");

  if (!attachments || attachments.length === 0) {
    const headers = [
      `From: ${fromHeader}`,
      `To: ${toHeader}`,
      `Subject: ${subject}`,
      `Date: ${dateStr}`,
      `Message-ID: ${messageId}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/plain; charset=UTF-8`,
      `Content-Transfer-Encoding: 8bit`,
      `X-ORAC-Transport: controlled-pilot`
    ];
    const payload = `${headers.join("\r\n")}\r\n\r\n${safeBody}\r\n`;
    return { messageId, payload };
  }

  // Scoped multipart/mixed MIME encoding for approved PDF attachments
  const boundary = `----=_Part_${crypto.randomBytes(16).toString("hex")}`;
  const headers = [
    `From: ${fromHeader}`,
    `To: ${toHeader}`,
    `Subject: ${subject}`,
    `Date: ${dateStr}`,
    `Message-ID: ${messageId}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    `X-ORAC-Transport: controlled-pilot`
  ];

  const parts = [
    `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${safeBody}`
  ];

  for (const att of attachments) {
    const filename = att.filename.replace(/[\r\n"/\\]/g, "_");
    const contentType = att.contentType || "application/pdf";
    const buffer = Buffer.isBuffer(att.content)
      ? att.content
      : Buffer.from(att.content, "base64");
    const extensions = { "application/pdf": "pdf", "image/jpeg": "jpg|jpeg", "image/png": "png", "image/webp": "webp" };
    if (!extensions[contentType] || !new RegExp("\\.(?:" + extensions[contentType] + ")$", "i").test(filename) || !holdsType(contentType, buffer)) {
      throw Object.assign(new Error("Email attachment type or content is not supported"), { status: 422, code: "EMAIL_ATTACHMENTS_UNSUPPORTED" });
    }
    const b64 = buffer.toString("base64");
    const foldedB64 = b64.match(/.{1,76}/g)?.join("\r\n") || "";
    parts.push(
      `--${boundary}\r\n` +
      `Content-Type: ${contentType}; name="${filename}"\r\n` +
      `Content-Transfer-Encoding: base64\r\n` +
      `Content-Disposition: attachment; filename="${filename}"\r\n\r\n` +
      `${foldedB64}`
    );
  }

  const payload = `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n--${boundary}--\r\n`;
  return { messageId, payload };
}

/**
 * Tags an SMTP failure with whether the message may nevertheless have been
 * accepted. SMTP cannot be rolled back: once the DATA payload has been written,
 * a timeout or dropped connection leaves the outcome UNKNOWN, not "failed".
 * A negative server reply (4xx/5xx) or any failure before DATA is definitive.
 *
 * @param {Error} error
 * @param {{ dataSent: boolean }} state dataSent = DATA payload written, no final reply yet
 */
export function markSmtpOutcome(error, { dataSent }) {
  error.outcomeUncertain = Boolean(dataSent);
  error.smtpStage = dataSent ? "after_data" : "before_data";
  return error;
}

/**
 * Executes a native SMTP conversation using Node.js net/tls sockets.
 */
function sendSmtpSocket({ host, port, secure, user, pass, from, to, mimePayload, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    let socket;
    let step = 0;
    let responseBuffer = "";
    let completed = false;

    const cleanup = () => {
      if (socket && !socket.destroyed) {
        socket.destroy();
      }
    };

    const timer = setTimeout(() => {
      if (!completed) {
        const dataSent = step >= 10;
        cleanup();
        reject(markSmtpOutcome(new Error(dataSent
          ? `SMTP server did not confirm the message within ${timeoutMs}ms after DATA was sent; the message may have been accepted`
          : `SMTP connection timed out after ${timeoutMs}ms while connecting to ${host}:${port}`), { dataSent }));
      }
    }, timeoutMs);

    const onData = (chunk) => {
      responseBuffer += chunk.toString();
      // Wait for a complete response line (e.g. "250 ...\r\n" or multi-line "250-...\r\n250 ...\r\n")
      const lines = responseBuffer.split(/\r?\n/);
      const lastLine = lines[lines.length - 2] || "";
      // Check if last line starts with 3 digits and a space (end of SMTP reply)
      if (!/^\d{3}\s/.test(lastLine)) {
        return; // Waiting for more data
      }

      const code = parseInt(lastLine.slice(0, 3), 10);
      const reply = responseBuffer;
      responseBuffer = ""; // Reset for next command

      if (code >= 400) {
        cleanup();
        clearTimeout(timer);
        const replyError = markSmtpOutcome(new Error(`SMTP server error (${code}): ${lastLine.slice(4).trim()}`), { dataSent: false });
        replyError.smtpCode = code;
        return reject(replyError);
      }

      try {
        switch (step) {
          case 0: // Initial greeting 220
            step = 1;
            socket.write(`EHLO orac-backend\r\n`);
            break;

          case 1: // Response to EHLO
            if (!secure && /(?:^|\r\n)250[ -]STARTTLS(?:\r\n|$)/i.test(reply)) {
              step = 2;
              socket.write(`STARTTLS\r\n`);
            } else if (secure) {
              step = 4;
              socket.write(`AUTH LOGIN\r\n`);
            } else {
              cleanup();
              clearTimeout(timer);
              reject(markSmtpOutcome(new Error("SMTP server did not offer STARTTLS; refusing plaintext authentication"), { dataSent: false }));
            }
            break;

          case 2: // Response to STARTTLS (220)
            // Upgrade socket to TLS
            socket.removeAllListeners("data");
            const tlsSocket = tls.connect({
              socket,
              host,
              servername: host,
              rejectUnauthorized: true
            }, () => {
              socket = tlsSocket;
              socket.on("data", onData);
              step = 3;
              socket.write(`EHLO orac-backend\r\n`);
            });
            tlsSocket.on("error", (err) => {
              const dataSent = step >= 10 && !completed;
              cleanup();
              clearTimeout(timer);
              reject(markSmtpOutcome(err, { dataSent }));
            });
            break;

          case 3: // Response to second EHLO after TLS
            step = 4;
            socket.write(`AUTH LOGIN\r\n`);
            break;

          case 4: // Response to AUTH LOGIN (334 Username)
            step = 5;
            socket.write(`${Buffer.from(user).toString("base64")}\r\n`);
            break;

          case 5: // Response to Username (334 Password)
            step = 6;
            socket.write(`${Buffer.from(pass).toString("base64")}\r\n`);
            break;

          case 6: // Response to Password (235 Auth successful)
            step = 7;
            socket.write(`MAIL FROM:<${from}>\r\n`);
            break;

          case 7: // Response to MAIL FROM (250 OK)
            step = 8;
            socket.write(`RCPT TO:<${to}>\r\n`);
            break;

          case 8: // Response to RCPT TO (250 OK)
            step = 9;
            socket.write(`DATA\r\n`);
            break;

          case 9: // Response to DATA (354 Start mail input)
            step = 10;
            // Send payload followed by \r\n.\r\n
            socket.write(mimePayload + "\r\n.\r\n");
            break;

          case 10: // Response to . (250 Message accepted)
            completed = true;
            step = 11;
            socket.write(`QUIT\r\n`, () => {
              clearTimeout(timer);
              resolve({ code, reply: lastLine.trim() });
            });
            break;

          case 11: // Response to QUIT (221 Bye)
            cleanup();
            break;
        }
      } catch (err) {
        const dataSent = step >= 10 && !completed;
        cleanup();
        clearTimeout(timer);
        reject(markSmtpOutcome(err, { dataSent }));
      }
    };

    if (secure) {
      socket = tls.connect({ host, port, servername: host, rejectUnauthorized: true });
    } else {
      socket = net.connect({ host, port });
    }

    socket.on("data", onData);
    socket.on("error", (err) => {
      if (completed) {
        cleanup();
        return;
      }
      const dataSent = step >= 10;
      cleanup();
      clearTimeout(timer);
      reject(markSmtpOutcome(err, { dataSent }));
    });
    socket.on("close", () => {
      const dataSent = step >= 10 && !completed;
      cleanup();
      if (!completed) {
        clearTimeout(timer);
        // No-op if the promise already settled (e.g. a rejected SMTP reply).
        reject(markSmtpOutcome(new Error(dataSent
          ? "SMTP connection closed after DATA was sent without a final reply; the message may have been accepted"
          : "SMTP connection closed before the message was sent"), { dataSent }));
      }
    });
  });
}

/**
 * Sends an email using the configured transport.
 * Enforces recipient allowlist and dry-run boundaries.
 */
export async function sendEmail({ to, toName = "", subject, body, html = null, attachments = [], messageId: requestedMessageId, purpose = "general" }) {
  if (!to) {
    throw Object.assign(new Error("Recipient email is required"), { status: 400 });
  }
  if (attachments && attachments.length > 0) {
    for (const att of attachments) {
      if (!att || typeof att !== "object" || !att.filename || !att.content) {
        throw Object.assign(new Error("Email attachments are not supported by this transport"), {
          status: 422, code: "EMAIL_ATTACHMENTS_UNSUPPORTED"
        });
      }
      const extensions = { "application/pdf": "pdf", "image/jpeg": "jpg|jpeg", "image/png": "png", "image/webp": "webp" };
      if (!/^[a-zA-Z0-9._-]+\.(?:pdf|jpg|jpeg|png|webp)$/i.test(att.filename) ||
          (att.contentType && !extensions[String(att.contentType).toLowerCase()])) {
        throw Object.assign(new Error("Only scoped PDF and signed-scan attachments are supported by this transport"), {
          status: 422, code: "EMAIL_ATTACHMENTS_UNSUPPORTED"
        });
      }
      let buffer = null;
      if (Buffer.isBuffer(att.content)) {
        buffer = att.content;
      } else if (typeof att.content === "string") {
        buffer = att.content.startsWith("%PDF")
          ? Buffer.from(att.content, "utf8")
          : Buffer.from(att.content, "base64");
      }
      const contentType = String(att.contentType || "application/pdf").toLowerCase();
      if (!buffer || buffer.length === 0 || !holdsType(contentType, buffer)) {
        throw Object.assign(new Error("Email attachments must be valid PDFs or signed scans matching their declared type"), {
          status: 422, code: "EMAIL_ATTACHMENTS_UNSUPPORTED"
        });
      }
      if (buffer.length > 10 * 1024 * 1024) {
        throw Object.assign(new Error("Attachment exceeds maximum allowed size (10MB)"), {
          status: 422, code: "EMAIL_ATTACHMENT_TOO_LARGE"
        });
      }
    }
  }

  // 1. Strict recipient allowlist validation
  if (!isRecipientPermitted(to)) {
    const error = new Error(
      `Safety Refusal: Recipient '${to}' is outside the controlled pilot allowlist. Real delivery is restricted to authorized test accounts.`
    );
    error.status = 403;
    error.code = "RECIPIENT_NOT_ALLOWED";
    throw error;
  }

  const config = getTransportConfig(purpose);

  // 2. Apply the delivery policy for this internally assigned purpose.
  if (config.dryRun) {
    const dryId = `dry_${crypto.randomBytes(8).toString("hex")}`;
    return {
      success: true,
      mode: "dry-run",
      messageId: dryId,
      recipient: to,
      subject,
      attachments_count: attachments.length,
      timestamp: new Date().toISOString(),
      notes: "Dry-run policy is active for this message. No external network transmission occurred."
    };
  }

  // 3. Live sending requires configured credentials
  if (!config.isConfigured) {
    const error = new Error(
      "Live sending requested but SMTP credentials (SMTP_HOST, SMTP_USER, SMTP_PASS) are not configured. Configure credentials to enable live delivery."
    );
    error.status = 503;
    error.code = "SMTP_UNCONFIGURED";
    throw error;
  }

  // 4. Build message
  const { messageId, payload } = buildMimeMessage({
    from: config.from,
    to,
    toName,
    subject,
    body,
    html,
    attachments,
    messageId: requestedMessageId
  });

  // 5. Transmit via native SMTP
  await sendSmtpSocket({
    host: config.host,
    port: config.port,
    secure: config.secure,
    user: config.user,
    pass: process.env.SMTP_PASS || "",
    from: config.from,
    to,
    mimePayload: payload
  });

  return {
    success: true,
    mode: "live-smtp",
    messageId,
    recipient: to,
    subject,
    attachments_count: attachments.length,
    timestamp: new Date().toISOString()
  };
}
