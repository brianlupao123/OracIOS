import { requirePermission } from "../permissions.js";
import { getActor } from "./coreController.js";
import { buildFinanceOpenOrders, exportFinanceOpenOrdersCsv } from "../financeOpenOrders.js";
import { formatBusinessDate, hashCsv } from "../businessTimezone.js";

function filtersFromQuery(query = {}) {
  return {
    department: query.department,
    billing_status: query.billing_status,
    evidence_status: query.evidence_status,
    currency: query.currency,
    reconciliation_only: query.reconciliation_only,
    open_only: query.open_only,
    q: query.q
  };
}

export function getFinanceOpenOrders(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "invoice");
  const data = buildFinanceOpenOrders(req.db, filtersFromQuery(req.query));
  return res.json({ success: true, data });
}

export function getPastelReviewOpenOrdersCsv(req, res) {
  const actor = getActor(req);
  requirePermission(actor, "exportPastel");
  const filters = filtersFromQuery(req.query);
  const bizDate = formatBusinessDate(new Date());
  const { csv, row_count, summary, totals_by_currency } = exportFinanceOpenOrdersCsv(req.db, filters);
  const sha256 = hashCsv(csv);

  if (req.store?.audit) {
    req.store.audit(req.db, actor, "pastel_export", "open_orders", "PASTEL_REVIEW_EXPORT_GENERATED", null, {
      export_type: "open_orders",
      accounting_posted: false,
      designation: "REVIEW_NON_POSTING",
      sha256,
      row_count,
      summary,
      totals_by_currency,
      generated_at: new Date().toISOString()
    });
  }

  res.header("Content-Type", "text/csv; charset=utf-8");
  res.header("Content-Disposition", `attachment; filename=orac-review-open-orders-${bizDate}.csv`);
  return res.send(csv);
}
