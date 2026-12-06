// Batch 5.3: pure field rules for the public auth and account forms. The server stays the authority
// (it checks credentials, tokens, rate limits and roles). Messages are specific and say what to do.
const EMAIL = /^\S+@\S+\.\S+$/;
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_BYTES = 72;

const emailProblem = (email, noun = "email address") => {
  const v = String(email ?? "").trim();
  if (!v) return `Enter your ${noun}`;
  if (!EMAIL.test(v)) return `Enter an ${noun} in the format name@company.com`;
  return "";
};

// Dev sign-in is by email only, so the password is not required here; the server decides.
export function validateLogin({ email }) {
  const p = emailProblem(email);
  return p ? [{ field: "email", message: p }] : [];
}

export function validateForgot({ email }) {
  const p = emailProblem(email);
  return p ? [{ field: "email", message: p }] : [];
}

export function validateReset({ newPassword, confirmPassword }) {
  const problems = [];
  const pw = String(newPassword ?? "");
  if (!pw) problems.push({ field: "newPassword", message: "Enter a new password" });
  else if (pw.length < MIN_PASSWORD_LENGTH) problems.push({ field: "newPassword", message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
  else if (new TextEncoder().encode(pw).length > MAX_PASSWORD_BYTES) problems.push({ field: "newPassword", message: `Password must be at most ${MAX_PASSWORD_BYTES} bytes. Some characters use more than one byte` });
  if (!confirmPassword) problems.push({ field: "confirmPassword", message: "Enter the same password again" });
  else if (pw && confirmPassword !== pw) problems.push({ field: "confirmPassword", message: "Passwords do not match" });
  return problems;
}

export function validateAccessRequest({ name, email, requested_role }) {
  const problems = [];
  if (!String(name ?? "").trim()) problems.push({ field: "name", message: "Enter your full name" });
  const e = emailProblem(email); if (e) problems.push({ field: "email", message: e });
  if (!requested_role) problems.push({ field: "requested_role", message: "Choose the role that matches your work" });
  return problems;
}

export const problemFor = (problems, field) => problems.find((p) => p.field === field)?.message || "";
export const withoutProblems = (problems, ...fields) => problems.filter((p) => !fields.includes(p.field));
