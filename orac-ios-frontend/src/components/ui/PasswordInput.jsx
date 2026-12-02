import React, { useState } from "react";
import Button from "./Button.jsx";
import Input from "./Input.jsx";

export default function PasswordInput({
  id,
  fieldName = "password",
  showCapsLockHint = false,
  disabled = false,
  "aria-describedby": describedBy,
  ...props
}) {
  const [visible, setVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const capsLockId = `${id}-caps-lock`;
  const description = [describedBy, showCapsLockHint && capsLock ? capsLockId : null]
    .filter(Boolean).join(" ") || undefined;

  function updateCapsLock(event) {
    setCapsLock(event.getModifierState("CapsLock"));
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        <Input
          {...props}
          id={id}
          className="min-w-0 flex-1"
          type={visible ? "text" : "password"}
          disabled={disabled}
          aria-describedby={description}
          onKeyDown={showCapsLockHint ? updateCapsLock : undefined}
          onKeyUp={showCapsLockHint ? updateCapsLock : undefined}
          onBlur={showCapsLockHint ? () => setCapsLock(false) : undefined}
        />
        <Button
          type="button"
          variant="link"
          className="shrink-0"
          aria-label={`${visible ? "Hide" : "Show"} ${fieldName}`}
          aria-controls={id}
          disabled={disabled}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? "Hide" : "Show"}
        </Button>
      </div>
      {showCapsLockHint && (
        <p id={capsLockId} role="status" className="text-ux-secondary text-orac-warning-text">
          {capsLock ? "Caps Lock is on." : ""}
        </p>
      )}
    </div>
  );
}
