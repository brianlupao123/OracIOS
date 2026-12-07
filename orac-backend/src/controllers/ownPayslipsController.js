import { randomBytes } from "node:crypto";
import { requirePermission } from "../permissions.js";
import { payslipBatchStatus } from "../payslipImport.js";
import { payslipReference, protectedPayslipPdf } from "../protectedPayslipPdf.js";
import { openIssuedPayslip, payslipKeyring, sealIssuedPayslip } from "../payslipIssuance.js";
import { companyFromProfile } from "./documentController.js";

function ownActor(req, res) {
  res.set("Cache-Control", "no-store");
  const actor = req.db.users.find((user) => user.id === req.user?.id);
  requirePermission(actor, "viewOwnPayslips");
  return actor;
}

function findOwnPayslip(req, res, action) {
  const actor = ownActor(req, res);
  const batches = req.db.payslip_import_batches || [];
  const batch = batches.find(({ id }) => id === req.params.id);
  const row = batch?.rows.find(({ worker_id }) => worker_id === actor.id);
  const issued = (req.db.payslip_issued_documents || [])
    .find((item) => item.batch_id === batch?.id && item.worker_id === actor.id);
  if (!row || batch.status !== "approved" || (!issued && payslipBatchStatus(batch, batches) !== "approved")) {
    return res.status(404).json({ success: false, message: "Payslip not found." });
  }
  const keyring = payslipKeyring();
  if (!keyring) return unavailable(res);
  return action({ batch, row, issued, keyring, actor });
}

function unavailable(res) {
  return res.status(503).json({ success: false, message: "Protected payslips are temporarily unavailable." });
}

export function listOwnPayslips(req, res) {
  const actor = ownActor(req, res);
  const available = Boolean(payslipKeyring());
  const batches = req.db.payslip_import_batches || [];
  const issued = new Map((req.db.payslip_issued_documents || [])
    .filter(({ worker_id }) => worker_id === actor.id).map((item) => [item.batch_id, item]));
  const records = [];
  if (available) {
    for (const batch of batches) {
      const row = batch.rows.find(({ worker_id }) => worker_id === actor.id);
      const artifact = issued.get(batch.id);
      const status = payslipBatchStatus(batch, batches);
      if (!row || batch.status !== "approved" || (!artifact && status !== "approved")) continue;
      records.push({
        id: batch.id, reference: artifact?.reference || payslipReference(batch, row),
        source_revision: batch.source_revision, period_start: batch.period_start,
        period_end: batch.period_end, currency: batch.currency, issued: Boolean(artifact),
        superseded: status === "superseded"
      });
    }
  }
  return res.json({ success: true, data: { available, records: records.reverse() } });
}

export function issueOwnPayslip(req, res) {
  return findOwnPayslip(req, res, async ({ batch, row, issued, keyring, actor }) => {
    let artifact = issued;
    try {
      if (artifact) {
        openIssuedPayslip(artifact, keyring);
      } else {
        const password = randomBytes(18).toString("base64url");
        const reference = payslipReference(batch, row);
        const bytes = await protectedPayslipPdf(batch, row, companyFromProfile(req.db.company_profile), password);
        artifact = sealIssuedPayslip({ batchId: batch.id, workerId: actor.id, reference, bytes, password, keyring });
      }
    } catch {
      return unavailable(res);
    }
    if (!issued) {
      (req.db.payslip_issued_documents ??= []).push(artifact);
      req.store.audit(req.db, actor, "payslip_issued_document", artifact.reference, "PAYSLIP_ISSUED", null, {
        batch_id: batch.id, source_revision: batch.source_revision
      });
    }
    return res.status(issued ? 200 : 201).json({ success: true, data: { reference: artifact.reference } });
  });
}

function readOwnIssuedPayslip(req, res, send) {
  return findOwnPayslip(req, res, ({ issued, keyring }) => {
    if (!issued) return res.status(409).json({ success: false, message: "Prepare the payslip before downloading it or viewing its password." });
    let opened;
    try {
      opened = openIssuedPayslip(issued, keyring);
    } catch {
      return unavailable(res);
    }
    return send(issued, opened);
  });
}

export function getOwnPayslipPassword(req, res) {
  return readOwnIssuedPayslip(req, res, (_issued, { password }) => res.json({ success: true, data: { password } }));
}

export function getOwnPayslipPdf(req, res) {
  return readOwnIssuedPayslip(req, res, (issued, { bytes }) => {
    res.set("X-Content-Type-Options", "nosniff");
    return res.attachment(issued.reference + ".pdf").type("application/pdf").send(bytes);
  });
}
