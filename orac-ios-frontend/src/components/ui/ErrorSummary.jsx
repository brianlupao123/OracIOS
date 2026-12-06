import React, { useEffect, useRef } from "react";

// Shared "There is a problem" summary (same behaviour as the B4a/B4b forms): takes focus when it
// appears, lists each problem as a link that focuses its control, and can carry a server message
// that is not tied to one field. problems: [{ field, message }]; fieldIds: { field: elementId }.
export default function ErrorSummary({ problems = [], fieldIds = {}, serverError = "" }) {
  const ref = useRef(null);
  const signature = problems.map((p) => `${p.field}:${p.message}`).join("|") + `|${serverError}`;
  useEffect(() => { if (problems.length || serverError) ref.current?.focus(); }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!problems.length && !serverError) return null;
  return (
    <div ref={ref} tabIndex={-1} role="alert" data-ux="error-summary"
      className="rounded-lg border border-orac-danger-border bg-orac-danger-bg p-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-orac-focus-ring">
      <p className="text-ux-label font-semibold text-orac-danger-text">There is a problem</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ux-secondary text-orac-danger-text">
        {serverError && <li>{serverError}</li>}
        {problems.map((p) => {
          const id = fieldIds[p.field];
          return (
            <li key={`${p.field}-${p.message}`}>
              {id ? <a href={`#${id}`} className="underline" onClick={(e) => { e.preventDefault(); document.getElementById(id)?.focus(); }}>{p.message}</a> : p.message}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
