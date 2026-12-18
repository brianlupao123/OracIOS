import { actorFor } from "../../controllers/internalWorkRequestsController.js";
import { authoriseOfficeReport, buildOfficeMonthlyReport, isReportMonth } from "../../services/officeMonthlyReports.js";

// ORAC_OFFICE_REPORT_ROLES (JSON array of role names) lets the company name roles that may read any
// office's report. Unset means appointment-only; no role is privileged by default.
function privilegedRoles(env = process.env) {
  try {
    const parsed = JSON.parse(env.ORAC_OFFICE_REPORT_ROLES || "[]");
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === "string") : [];
  } catch { return []; }
}

export function createMonthlyReportHandler({ readDirectory = null, clock = () => new Date(), extraSources = [], env = process.env } = {}) {
  return function getOfficeMonthlyReport(req, res) {
    const actor = actorFor(req);
    const fail = (status, message) => res.status(status).json({ success: false, message, error: message });
    const officeId = typeof req.query?.office_id === "string" ? req.query.office_id : "";
    if (!officeId || !isReportMonth(req.query?.month)) return fail(400, "office_id and month (YYYY-MM) are required.");
    let directory = null;
    try { directory = readDirectory ? readDirectory(req.db) : null; } catch { directory = null; }
    const now = clock();
    const decision = authoriseOfficeReport({ actor, officeId, directory, now, privilegedRoles: privilegedRoles(env) });
    if (!decision.ok) return fail(decision.status, decision.message || "You cannot view this office report.");
    const report = buildOfficeMonthlyReport({ db: req.db, office: decision.office, month: req.query.month, now, extraSources });
    req.store.audit(req.db, actor, "office_monthly_report", `${officeId}:${req.query.month}`, "OFFICE_MONTHLY_REPORT_GENERATED", null, {
      office_id: officeId, month: req.query.month, source_hash: report.source_hash,
      record_count: report.sections.reduce((sum, section) => sum + section.record_count, 0)
    });
    return res.json({ success: true, data: report });
  };
}

export function reportOffices(readDirectory) {
  return (req,res) => {
    const actor = actorFor(req);
    if (!actor?.is_active) return res.status(403).json({success:false, message:"Sign in with an active account."});
    const directory = readDirectory?.(req.db);
    const now = new Date();
    const allowed = privilegedRoles();
    const data = (directory?.offices || []).filter(o =>
      authoriseOfficeReport({actor, officeId:o.id, directory, now, privilegedRoles:allowed}).ok
    ).map(({id,name}) => ({id,name}));
    return res.json({success:true,data});
  };
}
