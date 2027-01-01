// Search the same approved fields as the export. Never search private fields on the raw record.
export function searchRegister(rows, fields, query) {
  const words = query.trim().toLowerCase().split(/\s+/);
  if (!words[0]) return rows;
  return rows.filter(row => {
    const text = fields.map(field => String(field.value(row) ?? "")).join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
}

export function cardState(person) {
  if (person.is_active === false || !person.staff_id_eligible || person.role === "Client Viewer") return null;
  if (!person.worker_ref) return "Missing staff ID";
  return person.staff_id_card_issued ? "Issued" : "Awaiting issue";
}
