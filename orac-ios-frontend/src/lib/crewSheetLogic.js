// Pure rules for typing one signed crew sheet: one Job Card, its crew, one or more work dates.
// No React, no fetch. The server checks every row again; nothing here guesses hours, names or dates.
//
// Form shape (kept flat so the on-device draft can hold it):
//   { dispatch_card_id, paper_reference, client_signatory,
//     workers: [{ key, technician_id, name, trade }],      technician_id "" = named on the paper, not in ORAC
//     days:    [{ id, date, activity }],
//     cells:   { "<day id>|<worker key>": { normal, ot_15, ot_20 } } }
export const HOUR_FIELDS = Object.freeze([["normal", "Normal"], ["ot_15", "1.5"], ["ot_20", "2.0"]]);
export const MAX_SHEET_ROWS = 250; // same limit as the server

const blank = (value) => value === "" || value === null || value === undefined;
const round = (value) => Math.round(value * 100) / 100;
const sameName = (a, b) => String(a || "").trim().replace(/\s+/g, " ").toLowerCase() === String(b || "").trim().replace(/\s+/g, " ").toLowerCase();

export const EMPTY_CREW_SHEET = () => ({
  dispatch_card_id: "", paper_reference: "", client_signatory: "",
  workers: [], days: [{ id: "d1", date: "", activity: "" }], cells: {}
});

export const cellKey = (day, worker) => `${day.id}|${worker.key}`;
export const cellOf = (form, day, worker) => form.cells[cellKey(day, worker)] || {};
export const hasHours = (cell) => HOUR_FIELDS.some(([field]) => !blank(cell?.[field]) && Number(cell[field]) !== 0);
export const cellTotal = (cell) => round(HOUR_FIELDS.reduce((sum, [field]) => sum + (Number(cell?.[field]) || 0), 0));

/** Something was typed from the paper. Choosing a Job Card alone is not worth keeping as an unfinished sheet. */
export const hasTypedContent = (form) => Boolean(form.paper_reference.trim() || form.client_signatory.trim()
  || form.days.some((day) => day.activity.trim()) || Object.values(form.cells).some(hasHours));

/** The people assigned to the Job Card are the starting list. People already typed in stay. */
export function chooseJob(form, job, profiles) {
  const assigned = [...new Set([...(job?.assigned_technician_ids || []), job?.assigned_technician_id].filter(Boolean))];
  const typed = form.workers.filter((worker) => form.days.some((day) => hasHours(cellOf(form, day, worker))));
  const crew = assigned.filter((id) => !typed.some((worker) => worker.technician_id === id))
    .map((id) => profiles.find((profile) => profile.id === id)).filter(Boolean).map(linkedWorker);
  return { ...form, dispatch_card_id: job?.id || "", workers: [...typed, ...crew] };
}

export const linkedWorker = (profile) => ({ key: profile.id, technician_id: profile.id, name: profile.name, trade: profile.trade || "" });

/** Adds someone named on the paper who has no worker record. Returns { form } or { error }. */
export function addNamedWorker(form, name, trade, profiles) {
  const clean = String(name || "").trim().replace(/\s+/g, " ");
  if (!clean) return { error: "Type the worker's name as written on the paper." };
  if (form.workers.some((worker) => sameName(worker.name, clean))) return { error: `${clean} is already on this sheet.` };
  if (profiles.some((profile) => sameName(profile.name, clean))) return { error: `${clean} has a worker record. Choose the name from the worker list so the hours reach the right person.` };
  return { form: { ...form, workers: [...form.workers, { key: `name:${clean.toLowerCase()}`, technician_id: "", name: clean, trade: String(trade || "").trim() }] } };
}

export function removeWorker(form, worker) {
  return {
    ...form, workers: form.workers.filter((item) => item.key !== worker.key),
    cells: Object.fromEntries(Object.entries(form.cells).filter(([key]) => !key.endsWith(`|${worker.key}`)))
  };
}

/** A further date on the same paper starts with the same crew and the same work description, and no hours. */
export function addDay(form) {
  const last = form.days[form.days.length - 1];
  const id = `d${Math.max(...form.days.map((day) => Number(day.id.slice(1)))) + 1}`;
  return { ...form, days: [...form.days, { id, date: nextDate(last.date), activity: last.activity }] };
}
export function removeDay(form, day) {
  return {
    ...form, days: form.days.filter((item) => item.id !== day.id),
    cells: Object.fromEntries(Object.entries(form.cells).filter(([key]) => !key.startsWith(`${day.id}|`)))
  };
}
function nextDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return "";
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** Writes the same hours into every worker who has none yet on that date. Typed hours are never replaced. */
export function fillEmpty(form, day, hours) {
  const cells = { ...form.cells };
  for (const worker of form.workers) if (!hasHours(cellOf(form, day, worker))) cells[cellKey(day, worker)] = { ...hours };
  return { ...form, cells };
}

/** One row per worker per date with hours. A worker without hours on a date was not there and gets no Timesheet. */
export function sheetRows(form) {
  return form.days.flatMap((day) => form.workers.filter((worker) => hasHours(cellOf(form, day, worker)))
    .map((worker) => ({ day, worker, cell: cellOf(form, day, worker) })));
}

export function sheetTotals(form) {
  const rows = sheetRows(form);
  return {
    rows: rows.length, hours: round(rows.reduce((sum, row) => sum + cellTotal(row.cell), 0)),
    workers: new Set(rows.map((row) => row.worker.key)).size, dates: new Set(rows.map((row) => row.day.id)).size,
    unlisted: [...new Set(rows.filter((row) => !row.worker.technician_id).map((row) => row.worker.name))]
  };
}

/** Everything that stops the sheet from being reviewed, in the order it appears on screen. */
export function crewSheetProblems(form, { today }) {
  const problems = [];
  if (!form.dispatch_card_id) problems.push("Choose the Job Card.");
  if (!form.paper_reference.trim()) problems.push("Enter the booklet and sheet reference written on the paper.");
  if (!form.client_signatory.trim()) problems.push("Enter the client representative who signed the paper.");
  const dates = new Set();
  form.days.forEach((day, index) => {
    const label = day.date || `Date ${index + 1}`;
    const worked = form.workers.filter((worker) => hasHours(cellOf(form, day, worker)));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date)) problems.push(`${label}: enter the work date.`);
    else if (day.date > today) problems.push(`${label} is in the future. Check the date on the paper.`);
    if (day.date && dates.has(day.date)) problems.push(`${label} is entered twice.`);
    dates.add(day.date);
    if (!day.activity.trim()) problems.push(`${label}: describe the work done.`);
    if (!worked.length) problems.push(`${label}: enter hours for at least one worker, or remove this date.`);
    for (const worker of form.workers) {
      const cell = cellOf(form, day, worker);
      const bad = HOUR_FIELDS.some(([field]) => !blank(cell[field]) && !(Number(cell[field]) >= 0 && Number(cell[field]) <= 24));
      if (bad || cellTotal(cell) > 24) problems.push(`${worker.name}, ${label}: hours must be between 0 and 24.`);
    }
  });
  const rows = sheetRows(form).length;
  if (rows > MAX_SHEET_ROWS) problems.push(`This sheet has ${rows} rows. Save at most ${MAX_SHEET_ROWS} at a time.`);
  return problems;
}

export function buildCrewSheet(form, { submit }) {
  const hours = (value) => (blank(value) ? 0 : Number(value));
  return {
    client_paper_reference: form.paper_reference.trim(), signatory_name_on_paper: form.client_signatory.trim(), submit: Boolean(submit),
    rows: sheetRows(form).map(({ day, worker, cell }) => ({
      dispatch_card_id: form.dispatch_card_id, work_date: day.date, activity: day.activity.trim(),
      hours_breakdown: { normal: hours(cell.normal), ot_15: hours(cell.ot_15), ot_20: hours(cell.ot_20) },
      ...(worker.technician_id ? { technician_id: worker.technician_id } : { worker_name: worker.name, ...(worker.trade ? { worker_category: worker.trade } : {}) })
    }))
  };
}

/** The server names refused rows by position. Turns that into the worker and date shown on the sheet. */
export function explainRefusedRows(form, issues) {
  const rows = sheetRows(form);
  return (issues || []).map((issue) => {
    const row = rows[issue.row - 1];
    return row ? `${row.worker.name}, ${row.day.date}: ${issue.message}` : issue.message;
  });
}

/** Keeps the paper details and crew so the next Job Card on the same paper can be typed. Hours are cleared. */
export const nextJobOnSamePaper = (form) => ({ ...EMPTY_CREW_SHEET(), paper_reference: form.paper_reference, client_signatory: form.client_signatory });

/**
 * One reference per content: repeating the same save after a lost reply returns the first result, and a corrected
 * sheet is a new request. `previous` is the last { key, id } used; it is small enough to keep with the on-device draft.
 */
export function requestFor(content, previous, newId) {
  const text = JSON.stringify(content);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  const key = `${text.length}-${hash.toString(36)}`;
  return previous?.key === key ? previous : { key, id: newId() };
}

/** Own paper drafts grouped by the paper they were typed from, so one photo and one press sends the whole sheet. */
export function paperDraftGroups(worksheets, isOwnDraft) {
  const groups = new Map();
  for (const sheet of worksheets.filter(isOwnDraft)) {
    const { client_paper_reference: reference, signatory_name_on_paper: signatory } = sheet.paper_entry;
    const key = `${reference}|${signatory}`;
    const group = groups.get(key) || { key, reference, signatory, sheets: [], hours: 0, missingPhoto: 0 };
    group.sheets.push(sheet);
    group.hours = round(group.hours + Number(sheet.hours || 0));
    if (!sheet.signed_copy_image) group.missingPhoto += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.reference.localeCompare(b.reference));
}

/** Typed hours keep a decimal point: "8,5" on a paper sheet is 8.5. */
export const typedHours = (value) => String(value).replace(",", ".").trim();
