// Batch 3.2: pure rules for the Admin client and entity forms (sites, plants, sections, equipment, catalog).
// Field names match the backend schemas exactly; the payload shape does not change. The server stays the
// authority: it is the only place duplicates are decided (today only equipment tag codes per mine site,
// and account emails). These helpers only check required fields and point a server refusal at its field.

export const ENTITY_FORM_FIELDS = {
  catalog_items: [
    { name: "item_code", label: "Item Code", required: true },
    { name: "item_name", label: "Item Name", required: true },
    { name: "unit_price", label: "Unit Price", required: true, type: "number", step: "0.01" },
  ],
  mine_sites: [
    { name: "name", label: "Name", required: true },
    { name: "location", label: "Location", required: false },
  ],
  plants: [
    { name: "name", label: "Name", required: true },
    { name: "plant_code", label: "Plant Code", required: true },
  ],
  plant_sections: [
    { name: "name", label: "Name", required: true },
    { name: "section_code", label: "Section Code", required: true },
  ],
  equipment_tags: [
    { name: "tag_code", label: "Tag Code", required: true },
    { name: "equipment_name", label: "Equipment Name", required: true },
  ],
};

export const CLIENT_FORM_FIELDS = [
  { name: "name", label: "Client Name", required: true },
  { name: "contact_person", label: "Contact Person", required: false },
  { name: "email", label: "Contact Email", required: false, type: "email" },
];

export const entityFieldId = (entity, name) => `entity-${entity}-${name}`;
export const PARENT_FIELD = "parent";

export function entityFieldIds(entity) {
  const ids = { [PARENT_FIELD]: entityFieldId(entity, PARENT_FIELD) };
  for (const f of ENTITY_FORM_FIELDS[entity] || []) ids[f.name] = entityFieldId(entity, f.name);
  return ids;
}

export function validateEntityFields(entity, values, { parentField = null, parentId = "", parentNoun = "parent" } = {}) {
  const problems = [];
  if (parentField && !parentId) problems.push({ field: PARENT_FIELD, message: `Select a ${parentNoun}` });
  for (const f of ENTITY_FORM_FIELDS[entity] || []) {
    const v = String(values?.[f.name] ?? "").trim();
    if (f.required && !v) problems.push({ field: f.name, message: `Enter the ${f.label.toLowerCase()}` });
    else if (f.type === "number" && v && !Number.isFinite(Number(v))) problems.push({ field: f.name, message: `${f.label} must be a number` });
    else if (f.name === "unit_price" && v && Number(v) < 0) problems.push({ field: f.name, message: "Unit price cannot be negative" });
  }
  return problems;
}

export function validateClientFields(values) {
  const problems = [];
  if (!String(values?.name ?? "").trim()) problems.push({ field: "name", message: "Enter the client name" });
  const email = String(values?.email ?? "").trim();
  if (email && !/^\S+@\S+\.\S+$/.test(email)) problems.push({ field: "email", message: "Enter a valid contact email, or leave it empty" });
  return problems;
}

// Point a server refusal at the field it is about, so the summary link moves focus there.
export function fieldForServerMessage(entity, message) {
  const m = String(message || "").toLowerCase();
  if (entity === "equipment_tags" && m.includes("tag code")) return "tag_code";
  if (entity === "catalog_items" && m.includes("unit price")) return "unit_price";
  // Register Client's optional main salesperson (refused when not an active Sales user).
  if (entity === "clients" && m.includes("salesperson")) return "primary_sales_owner_id";
  if (entity === "clients" && m.includes("email")) return "email";
  if (m.includes("parent") || m.includes("inactive") && m.includes("select")) return PARENT_FIELD;
  return null;
}

export const withoutProblems = (problems, ...fields) => problems.filter((p) => !fields.includes(p.field));
