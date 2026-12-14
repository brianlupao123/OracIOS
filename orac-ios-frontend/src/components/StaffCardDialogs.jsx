import React, { useEffect, useRef, useState } from "react";
import { admin } from "../api/client.js";
import { scannerSupport } from "../attendanceModel.js";
import { startBadgeScan } from "../attendanceScanner.js";
import Modal from "./Modal.jsx";
import PaperPhotoField from "./PaperPhotoField.jsx";
import { ErrorBanner } from "./PageStates.jsx";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import Input from "./ui/Input.jsx";

export function StaffCardSettings({ staff, onClose }) {
  const [photo, setPhoto] = useState("");
  const [expiry, setExpiry] = useState("");
  const [attendanceEnabled, setAttendanceEnabled] = useState(false);
  const [phase, setPhase] = useState("loading");
  const [fetchAttempt, setFetchAttempt] = useState(0);
  const [error, setError] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setPhase("loading");
    setError("");
    admin.staffCardSettings(staff.id).then(data => {
      if (!alive) return;
      setPhoto(data.photo_data_url || "");
      setExpiry(data.expires_on || "");
      setAttendanceEnabled(data.attendance_enabled === true);
      setPhase("editing");
    }).catch(err => {
      if (!alive) return;
      setError(err.message);
      setPhase("load-error");
    });
    return () => { alive = false; };
  }, [staff.id, fetchAttempt]);

  async function save(event) {
    event.preventDefault();
    if (photoBusy || phase !== "editing") return;
    setPhase("saving");
    setError("");
    try {
      await admin.saveStaffCardSettings(staff.id, {
        photo_data_url: photo || null,
        expires_on: expiry || null,
        attendance_enabled: staff.role === "Technician" ? attendanceEnabled : undefined
      });
      onClose(true);
    } catch (err) {
      setError(err.message);
      setPhase("editing");
    }
  }

  return (
    <Modal isOpen title="Staff Card Details" onClose={() => { if (phase !== "saving") onClose(); }} size="lg">
      <form className="space-y-4" onSubmit={save}>
        <p className="text-ux-body font-semibold">{staff.name}</p>
        <p className="text-ux-secondary text-orac-text-secondary">Changes apply the next time you issue or reissue this card.</p>
        {error && <ErrorBanner message={error} />}
        {phase === "loading" && <p role="status">Loading saved card details…</p>}
        {phase === "load-error" && <Button onClick={() => setFetchAttempt(n => n + 1)}>Try again</Button>}
        {["editing", "saving"].includes(phase) && <>
          <fieldset className="space-y-2">
            <legend className="text-ux-label font-semibold">Staff photo (optional)</legend>
            <PaperPhotoField mode="portrait" idPrefix="staff-portrait" value={photo} onChange={setPhoto} onError={setError}
              onBusyChange={setPhotoBusy} disabled={phase === "saving"} />
          </fieldset>
          <Field id="staff-card-expiry" label="Expiry date (optional)">
            <Input type="date" id="staff-card-expiry" value={expiry} onChange={event => setExpiry(event.target.value)}
              disabled={phase === "saving"} />
          </Field>
          {staff.role === "Technician" && (
            <label className="flex items-start gap-2 text-ux-secondary">
              <Input type="checkbox" id="staff-card-attendance" checked={attendanceEnabled} onChange={event => setAttendanceEnabled(event.target.checked)}
                disabled={phase === "saving"} className="mt-1 !h-4 !min-h-0 !w-4 shrink-0"
                aria-labelledby="staff-card-attendance-label" />
              <span id="staff-card-attendance-label">Use the issued card for attendance. The Technician still enters their private PIN.</span>
            </label>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => onClose()} disabled={phase === "saving"}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={phase === "saving" || photoBusy}>
              {phase === "saving" ? "Saving…" : "Save card details"}
            </Button>
          </div>
        </>}
      </form>
    </Modal>
  );
}

const validCode = raw => {
  const token = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return { ok: /^SID1-[0-9A-F]{20}$/.test(token), token };
};

export function StaffCardVerifier({ onClose }) {
  const [code, setCode] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [scanHint, setScanHint] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const video = useRef(null);
  const stop = useRef(null);
  const sequence = useRef(0);

  useEffect(() => () => {
    sequence.current += 1;
    stop.current?.();
  }, []);

  function stopCamera() {
    sequence.current += 1;
    stop.current?.();
    stop.current = null;
    setScanning(false);
    setScanHint("");
  }

  async function verify(raw) {
    stopCamera();
    setStatus("");
    setError("");
    const value = validCode(raw);
    if (!value.ok) {
      setError("Enter the verification code from the back of the Staff ID Card.");
      return;
    }
    setBusy(true);
    try {
      const data = await admin.verifyStaffCard(value.token);
      setStatus(data.status);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function scan() {
    const attempt = ++sequence.current;
    setError("");
    setStatus("");
    setScanning(true);
    try {
      const cancel = await startBadgeScan({
        video: video.current, acceptPayload: validCode,
        onToken: token => { if (attempt === sequence.current) { setCode(token); void verify(token); } },
        onUnreadable: () => { if (attempt === sequence.current) setScanHint("That code is not a Staff ID Card. Try the QR on the back."); }
      });
      if (attempt === sequence.current) stop.current = cancel;
      else cancel();
    } catch {
      if (attempt === sequence.current) {
        setScanning(false);
        setError("The camera could not be started. Enter the verification code manually.");
      }
    }
  }

  return (
    <Modal isOpen title="Verify Staff Card" onClose={onClose}>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void verify(code); }}>
        <p className="text-ux-secondary text-orac-text-secondary">Scan the QR on the back or enter its verification code. The result shows the card’s status.</p>
        <video ref={video} muted playsInline hidden={!scanning} className="w-full rounded-lg" aria-label="Staff ID Card scan camera" />
        {scannerSupport().supported && <Button variant="secondary" disabled={busy} onClick={scanning ? stopCamera : scan}>
          {scanning ? "Stop camera" : "Scan card"}
        </Button>}
        {scanHint && <p role="status">{scanHint}</p>}
        <Field id="staff-card-code" label="Verification code">
          <Input id="staff-card-code" value={code} onChange={event => { setCode(event.target.value); setStatus(""); setError(""); }}
            maxLength={40} autoComplete="off" spellCheck={false} />
        </Field>
        <Button type="submit" variant="primary" disabled={busy}>{busy ? "Checking…" : "Check card"}</Button>
        {error && <ErrorBanner message={error} />}
        {status && <p role="status" className="rounded-lg border border-orac-border p-3 font-semibold">Card status: {status}</p>}
      </form>
    </Modal>
  );
}
