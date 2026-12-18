import { reportOffices } from "./monthlyReportHandler.js";
import { Router } from "express";
import { createOfficeOperationsHandlers } from "./dueItems.js";
import { createMonthlyReportHandler } from "./monthlyReportHandler.js";

// Mounted by the integrator behind the normal authentication middleware (see INTEGRATION_NOTES.md).
// readDirectory is the optional lane 01 adapter: readOfficeDirectory(db) -> { offices, appointments, employment }.
export function createOfficeOperationsRouter({ readDirectory = null } = {}) {
  const handlers = createOfficeOperationsHandlers({ readDirectory });
  const router = Router();
  router.get("/finance-due-items", handlers.listDueItems);
  router.post("/finance-due-items", handlers.createDueItem);
  router.patch("/finance-due-items/:id", handlers.amendDueItem);
  router.post("/finance-due-items/:id/state", handlers.setDueItemState);
  router.get("/reports/offices", reportOffices(readDirectory));
  router.get("/reports/monthly", createMonthlyReportHandler({ readDirectory }));
  return router;
}
