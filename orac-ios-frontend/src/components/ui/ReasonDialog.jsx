import React, { useEffect, useId, useRef, useState } from "react";
import Modal from "../Modal.jsx";
import Button from "./Button.jsx";
import Field from "./Field.jsx";
import Textarea from "./Textarea.jsx";
import { reasonProblem } from "../../lib/reasonDialogModel.js";

// Batch 5.1: in-page replacement for window.prompt(). A persistent label, a specific linked error,
// focus into the field, Escape or Cancel closes without acting, and focus returns to the trigger
// (Modal handles return). The caller keeps every server rule (four-eyes, approval) untouched.
export default function ReasonDialog({
  isOpen, title, label, hint = "", confirmText = "Confirm", cancelText = "Cancel",
  required = true, maxLength = 500, tone = "primary", busy = false, onCancel, onConfirm,
}) {
  const fieldId = useId().replace(/:/g, "") + "-reason";
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const summaryRef = useRef(null);
  const fieldRef = useRef(null);

  useEffect(() => { if (isOpen) { setValue(""); setError(""); setTimeout(() => fieldRef.current?.focus(), 0); } }, [isOpen]);
  useEffect(() => { if (error) summaryRef.current?.focus(); }, [error]);

  function submit(event) {
    event.preventDefault();
    const problem = reasonProblem(value, { required, maxLength, label });
    if (problem) { setError(problem); return; }
    onConfirm?.(value.trim());
  }

  return (
    <Modal title={title} isOpen={isOpen} onClose={onCancel} size="md">
      <form noValidate onSubmit={submit} className="space-y-4">
        {error && (
          <div ref={summaryRef} tabIndex={-1} role="alert" className="rounded-lg border border-orac-danger-border bg-orac-danger-bg p-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-orac-focus-ring">
            <p className="text-ux-label font-semibold text-orac-danger-text">There is a problem</p>
            <ul className="mt-1 list-disc pl-5 text-ux-secondary text-orac-danger-text">
              <li><a href={`#${fieldId}`} className="underline" onClick={(e) => { e.preventDefault(); fieldRef.current?.focus(); }}>{error}</a></li>
            </ul>
          </div>
        )}
        <Field id={fieldId} label={label} required={required} hint={hint} error={error} summary>
          <Textarea id={fieldId} ref={fieldRef} name="reason" rows={3} maxLength={maxLength} value={value}
            onChange={(e) => { setValue(e.target.value); if (error) setError(""); }} />
        </Field>
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-orac-border-default pt-4">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>{cancelText}</Button>
          <Button type="submit" variant={tone === "danger" ? "danger" : "primary"} disabled={busy}>{busy ? "Processing..." : confirmText}</Button>
        </div>
      </form>
    </Modal>
  );
}
