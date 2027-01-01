// The API always decides the stored amount. Never invent a tax rate when
// the hosted portal has not received an approved company configuration.
export function quotationPreview(profile, form, hosted) {
  const config = profile?.quotation_tax_configuration;
  if (config?.approved === true) {
    const { tax_status: status, applied_tax_rate: rate } = config;
    const valid = status === "taxable"
      ? Number.isFinite(rate) && rate > 0 && rate <= 1
      : ["zero-rated", "exempt"].includes(status) && rate === 0;
    if (valid) return { controlled: true, approved: true, pending: false, status, rate };
  } else if (!hosted) {
    return { controlled: false, approved: false, pending: false,
      status: form.tax_status || "provisional", rate: form.applied_tax_rate };
  }
  return {
    controlled: true, approved: false, pending: true, status: "unconfigured", rate: null,
    message: profile == null
      ? "The company tax setting could not be loaded. Refresh quotations to try again."
      : "An approved tax setting is required before sending. Ask Admin or Management to record the Finance decision."
  };
}

export function draftTaxNote(quote, preview, retry) {
  if (retry || quote.status !== "Draft" || !preview.controlled) return "";
  if (preview.pending) return preview.message;
  if (quote.tax_status !== preview.status || quote.applied_tax_rate !== preview.rate || quote.tax_approved === false) {
    return "Review the current tax setting in Edit, save the draft and check the updated total before sending.";
  }
  return "";
}
