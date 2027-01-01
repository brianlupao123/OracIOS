export const TECHNICIAN_TRADES = [
  "Fitter",
  "Fitter Assistant",
  "Boilermaker",
  "Boilermaker Assistant",
  "Instrument Technician",
  "Instrument Assistant",
  "Scaffolder Assistant",
  "Rigger Assistant",
  "General Hand",
  "Plumber",
  "Plumber Assistant",
  "Welder Assistant",
  "Electrician",
  "Welder",
  "Rigger"
];

// The trade as ORAC writes it: a listed trade keeps its spelling, any other trade is kept as typed. Null when it is not a trade name.
export function tradeName(value) {
  const typed = String(value ?? "").trim().replace(/\s+/g, " ");
  const listed = TECHNICIAN_TRADES.find((trade) => trade.toLowerCase() === typed.toLowerCase());
  return listed || (/^\p{L}[\p{L}\p{N} &/()-]{1,39}$/u.test(typed) ? typed : null);
}

export function isTechnicianTrade(value) {
  return value === null || value === undefined || TECHNICIAN_TRADES.includes(value);
}
