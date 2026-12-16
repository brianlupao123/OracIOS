import { Router } from "express";
import { validateEvidenceImages } from "../../middleware/validateEvidenceImages.js";

const routes = Router();
routes.use(validateEvidenceImages);
export default routes;
