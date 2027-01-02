import React, { useState } from "react";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import Button from "./ui/Button.jsx";
import { demoRoles, demoSession } from "../stagingDemo.js";

export default function DemoRoles({ busy, select, retryRole, resetForm }) {
  const [open, setOpen] = useState(Boolean(retryRole));
  const [retry, setRetry] = useState(retryRole);
  const [code, setCode] = useState("");
  const [active, setActive] = useState(() => demoSession.active());
  function unlock() {
    if (busy || !code.trim()) return;
    demoSession.load(code);
    setCode("");
    setActive(true);
    setOpen(false);
    if (retry) select(retry);
  }

  function end() {
    demoSession.clear();
    setCode("");
    setRetry("");
    setActive(false);
    setOpen(false);
    resetForm();
  }

  return (
    <div className="mb-3 space-y-2 text-left">
      <Select id="demo-access" aria-label="Demo access" value="" disabled={busy}
        onChange={event => {
          const value = event.target.value;
          if (value === "open") { setOpen(true); return; }
          if (value === "end") { end(); return; }
          if (demoSession.active()) select(value);
          else { setActive(false); setRetry(value); setOpen(true); }
        }}>
        <option value="" disabled>Demo access</option>
        {active ? demoRoles.map(({ email, role }) => <option key={email} value={email}>{role}</option>) : <option value="open">Enter demo code</option>}
        {active && <option value="end">End demo session</option>}
      </Select>
      {open && !active && <div className="space-y-2" onKeyDown={event => { if (event.target.id === "demo-code" && event.key === "Enter") { event.preventDefault(); event.stopPropagation(); unlock(); } }}>
        <label htmlFor="demo-code">Demo access code</label>
        <Input id="demo-code" type="password" autoComplete="off" autoFocus disabled={busy} value={code} onChange={e => setCode(e.target.value)} required />
        <Button type="button" disabled={busy || !code.trim()} onClick={unlock}>
          {retry ? "Retry " + demoRoles.find(role => role.email === retry)?.role : "Open demo roles"}
        </Button>
        <Button type="button" disabled={busy} onClick={end}>Cancel</Button>
      </div>}
    </div>
  );
}
