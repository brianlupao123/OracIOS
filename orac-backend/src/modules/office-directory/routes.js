// Admin + staff routes for the office directory. Mounted from modules/admin/routes.js.
import { Router } from "express";
import {
  getDirectory, getRoutingOffices, postOffice, patchOffice, archiveOffice, restoreOffice,
  postActivity, patchActivity, archiveActivity, restoreActivity,
  postAppointment, patchAppointment, archiveAppointment, postSuccessor,
  previewImport, commitImport, rollbackImport, getImports
} from "./controller.js";

const r = Router();
r.get("/office-directory", getDirectory);
r.get("/office-directory/routing-offices", getRoutingOffices);
r.post("/admin/offices", postOffice);
r.patch("/admin/offices/:id", patchOffice);
r.post("/admin/offices/:id/archive", archiveOffice);
r.post("/admin/offices/:id/restore", restoreOffice);
r.post("/admin/office-activities", postActivity);
r.patch("/admin/office-activities/:id", patchActivity);
r.post("/admin/office-activities/:id/archive", archiveActivity);
r.post("/admin/office-activities/:id/restore", restoreActivity);
r.post("/admin/office-appointments", postAppointment);
r.patch("/admin/office-appointments/:id", patchAppointment);
r.post("/admin/office-appointments/:id/archive", archiveAppointment);
r.post("/admin/office-appointments/:id/succeed", postSuccessor);
r.get("/admin/office-imports", getImports);
r.post("/admin/office-imports/preview", previewImport);
r.post("/admin/office-imports/commit", commitImport);
r.post("/admin/office-imports/:id/rollback", rollbackImport);
export default r;
