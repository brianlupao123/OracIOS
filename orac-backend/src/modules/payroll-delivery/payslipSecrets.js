// Checks on the payslip password and its separation from the attendance PIN. Pure.
// The password is generated elsewhere (ownPayslipsController); this only judges it.
export function passwordProblems(password) {
  const out = [];
  if (typeof password !== "string") return ["PASSWORD_MISSING"];
  if (password.length < 24) out.push("PASSWORD_TOO_SHORT");
  if (new Set(password).size < 12) out.push("PASSWORD_LOW_VARIETY");
  if (/(.)\1{3,}/.test(password)) out.push("PASSWORD_REPEATED_RUN");
  if (!/^[A-Za-z0-9_-]+$/.test(password)) out.push("PASSWORD_UNEXPECTED_ALPHABET");
  return out;
}

// pin: the worker's attendance PIN (fictional in tests). haystacks: named strings or buffers that must not hold it.
export function separationProblems({ password, pin, haystacks = {} }) {
  const out = [...passwordProblems(password)];
  if (typeof pin !== "string" || pin.length < 4) return [...out, "PIN_NOT_SUPPLIED"];
  if (password === pin || String(password).includes(pin)) out.push("PASSWORD_CONTAINS_PIN");
  for (const [name, value] of Object.entries(haystacks)) {
    const text = Buffer.isBuffer(value) ? value.toString("latin1") : String(value);
    if (text.includes(String(password))) out.push("PASSWORD_LEAKED_IN_" + name.toUpperCase());
    if (pin.length >= 6 && text.includes(pin)) out.push("PIN_LEAKED_IN_" + name.toUpperCase());
  }
  return out;
}
