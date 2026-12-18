// Fictional fixtures only. Every row is labelled FICTIONAL and flagged placeholder, so the production guard refuses it.
export const FICTIONAL_OFFICE_COUNT = 13;
export const FICTIONAL_OFFICE_ROWS = Object.freeze(
  Array.from({ length: FICTIONAL_OFFICE_COUNT }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return Object.freeze({ code: `FX-OFFICE-${n}`, name: `FICTIONAL Placeholder Office ${n}`, description: "Fictional placeholder for rehearsal only. Not a real office.", placeholder: true });
  })
);
