// Pure rules for ReasonDialog (Batch 5.1). Kept out of the component so node tests can check them.
export function reasonProblem(value, { required = true, maxLength = 500, label = "Reason" } = {}) {
  const text = String(value ?? "").trim();
  const noun = String(label || "Reason").replace(/\s*\(.*\)\s*$/, "").toLowerCase();
  if (required && !text) return `Enter a ${noun}`;
  if (text.length > maxLength) return `${label} must be ${maxLength} characters or fewer`;
  return "";
}
