import React, { useCallback, useEffect, useState } from "react";
import { attendancePortal } from "../api/client.js";
import { isValidPin, isWeakAttendancePin, sanitizePinInput } from "../attendanceModel.js";
import { formatDateTime } from "../lib/format.js";
import Button from "./ui/Button.jsx";
import Field from "./ui/Field.jsx";
import PasswordInput from "./ui/PasswordInput.jsx";
import Notice from "./ui/Notice.jsx";
import Panel from "./ui/Panel.jsx";
import SectionTitle from "./ui/SectionTitle.jsx";

// Self-service 6-digit PIN setup and update panel for a signed-in Technician.
// PIN values live in component state only and are cleared on save or cancel.
export default function AttendancePinPanel({ pinLength = 6 }) {
  const [pinState, setPinState] = useState({ phase: "loading", has_pin: false, locked: false, pin_set_at: null });
  const [open, setOpen] = useState(false);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const loadPinStatus = useCallback(async () => {
    try {
      const data = await attendancePortal.pinStatus();
      setPinState({ phase: "ready", has_pin: Boolean(data?.has_pin), locked: Boolean(data?.locked), pin_set_at: data?.pin_set_at || null });
    } catch {
      setPinState((prev) => ({ ...prev, phase: "error" }));
    }
  }, []);

  useEffect(() => { loadPinStatus(); }, [loadPinStatus]);

  const clearFields = () => {
    setCurrentPin("");
    setNewPin("");
    setConfirmPin("");
  };

  const weakPin = isWeakAttendancePin(newPin, pinLength);
  const canSave = !busy
    && !pinState.locked
    && (!pinState.has_pin || isValidPin(currentPin, pinLength))
    && isValidPin(newPin, pinLength)
    && !weakPin
    && newPin === confirmPin;

  const savePin = async () => {
    if (!canSave) return;
    setBusy(true);
    setMessage(null);
    try {
      const payload = pinState.has_pin ? { current_pin: currentPin, pin: newPin } : { pin: newPin };
      await attendancePortal.setPin(payload);
      clearFields();
      setOpen(false);
      setMessage({ variant: "success", text: "Your attendance PIN has been saved privately on your account." });
      await loadPinStatus();
    } catch (error) {
      clearFields();
      setMessage({ variant: "error", text: error?.message || "Your attendance PIN could not be updated." });
      await loadPinStatus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel header={<SectionTitle>My attendance PIN</SectionTitle>}>
      <div role="group" aria-label="Attendance PIN settings" className="space-y-4">
        {pinState.locked ? (
          <Notice variant="warning">
            Your attendance PIN is currently locked after repeated failed attempts. Ask Operations or Admin to clear your PIN before setting a new one.
          </Notice>
        ) : pinState.has_pin ? (
          <Notice variant="info">
            Your {pinLength}-digit attendance PIN is active{pinState.pin_set_at ? ` (set ${formatDateTime(pinState.pin_set_at)})` : ""}. Supervisors and Admins cannot view it.
          </Notice>
        ) : (
          <Notice variant="warning">
            You have not set a {pinLength}-digit attendance PIN yet. Set your own PIN before clocking in with your QR badge.
          </Notice>
        )}

        {message && <Notice variant={message.variant}>{message.text}</Notice>}

        {!pinState.locked && !open && (
          <Button variant="secondary" onClick={() => { setMessage(null); clearFields(); setOpen(true); }}>
            {pinState.has_pin ? "Change my PIN" : "Set my PIN"}
          </Button>
        )}

        {open && !pinState.locked && (
          <div className="space-y-4 border-t border-orac-border-default pt-4">
            {pinState.has_pin && (
              <Field id="pin-current" label="Current PIN" required>
                <PasswordInput
                  id="pin-current"
                  fieldName="current PIN"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  maxLength={pinLength}
                  value={currentPin}
                  onChange={(e) => setCurrentPin(sanitizePinInput(e.target.value, pinLength))}
                  disabled={busy}
                />
              </Field>
            )}
            <Field id="pin-new" label={`New ${pinLength}-digit PIN`} required hint={weakPin ? "Choose a less predictable PIN (avoid repeated digits or simple sequences)." : "Numeric digits only; kept private on your account."}>
              <PasswordInput
                id="pin-new"
                fieldName="new PIN"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={pinLength}
                value={newPin}
                onChange={(e) => setNewPin(sanitizePinInput(e.target.value, pinLength))}
                disabled={busy}
              />
            </Field>
            <Field id="pin-confirm" label="Confirm new PIN" required hint={confirmPin && confirmPin !== newPin ? "PIN entries do not match." : undefined}>
              <PasswordInput
                id="pin-confirm"
                fieldName="confirmed PIN"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={pinLength}
                value={confirmPin}
                onChange={(e) => setConfirmPin(sanitizePinInput(e.target.value, pinLength))}
                disabled={busy}
              />
            </Field>
            <div className="flex flex-wrap gap-3">
              <Button variant="primary" loading={busy} disabled={!canSave} onClick={savePin}>Save PIN</Button>
              <Button variant="secondary" disabled={busy} onClick={() => { clearFields(); setOpen(false); }}>Cancel</Button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}
