// HR employment routes. Mounted from modules/hr/routes.js (existing HR-authorised entry point).
import { Router } from "express";
import { getEmployment, postEmployment, patchEmployment } from "./controller.js";

const r = Router();
r.get("/hr/employment", getEmployment);
r.post("/hr/employment", postEmployment);
r.patch("/hr/employment/:id", patchEmployment);
export default r;
