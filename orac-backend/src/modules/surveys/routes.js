/**
 * Surveys Module Routes
 */
import { Router } from "express";
import {
  bookSurvey, listSurveys, getSurveyMeetingAccess,
  completeSurveyWithNotes, getSurveySummary,
  convertBookingToSurvey, getSurveyBookingOptions
} from "../../controllers/surveyController.js";

import {
  requestSurvey, mySurveyAssignments, surveySpecialists, changeAppointment
} from "./appointments.js";

const surveysRouter = Router();

surveysRouter.post("/surveys/requests", requestSurvey);
surveysRouter.get("/surveys/assignments", mySurveyAssignments);
surveysRouter.get("/surveys/requests/:id/specialists", surveySpecialists);
surveysRouter.post("/surveys/requests/:id/appointment", changeAppointment);

surveysRouter.get("/surveys/booking-options", getSurveyBookingOptions);
surveysRouter.post("/surveys/book", bookSurvey);
surveysRouter.post("/surveys/convert-booking", convertBookingToSurvey);
surveysRouter.get("/surveys", listSurveys);
surveysRouter.get("/surveys/:id/room", getSurveyMeetingAccess);
surveysRouter.post("/surveys/:id/notes", completeSurveyWithNotes);
// Old browser sessions get a clear error without changing any survey or quotation.
surveysRouter.post("/surveys/:id/extract-ai-scope", (_req, res) => {
  res.status(410).json({ success: false, message: "This action has been retired. Refresh the page, save reviewed survey notes, and create quotations in Quotations." });
});
surveysRouter.get("/surveys/summary", getSurveySummary);

export default surveysRouter;
