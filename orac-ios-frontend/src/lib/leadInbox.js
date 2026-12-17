// Sales "Ready to quote" list: what kind of request a lead is, and the reference the customer was given.
//
// A website enquiry posted to POST /api/leads (Contact / Quote) gets the lead id as its customer reference. A
// technical survey request posted to POST /api/public/enquiries carries enquiry_type "survey" and an 8-character
// website_reference (also its booking reference when a slot was booked). Showing and searching both lets Sales find
// the exact request a customer quotes, and keeps a survey booking visibly separate from a general enquiry.
const TYPE_LABELS = Object.freeze({
  survey: "Technical survey request",
  emergency: "Emergency call-out",
  quote: "Quote request",
  contact: "General enquiry"
});

export function leadTypeLabel(lead) {
  return TYPE_LABELS[lead?.enquiry_type] || (lead?.urgency === "urgent" ? "Urgent enquiry" : "Enquiry");
}

export function leadReference(lead) {
  return String(lead?.website_reference || lead?.id || "");
}

export function leadSearchFields(lead) {
  return [lead?.company_name, lead?.service_need, lead?.contact_name, leadReference(lead), lead?.id];
}

export function newestLeadsFirst(leads) {
  return [...(leads || [])].sort((a, b) => String(b?.created_at || "").localeCompare(String(a?.created_at || "")));
}
