import React, { useState } from "react";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import Button from "./ui/Button.jsx";
import { demoRoles, demoSession } from "../stagingDemo.js";

export default function DemoRoles({ busy, select }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [active, setActive] = useState(() => demoSession.active());
  return (
    <div className="mb-3 space-y-2 text-left">
      <Select id="demo-access" aria-label="Demo access" value="" disabled={busy}
        onChange={event => {
          const value = event.target.value;
          if (value === "open") { setOpen(true); return; }
          if (value === "end") { demoSession.clear(); setActive(false); setOpen(false); return; }
          if (demoSession.active()) select(value);
          else setOpen(true);
        }}>
        <option value="" disabled>Demo access</option>
        {active ? demoRoles.map(({ email, role }) => <option key={email} value={email}>{role}</option>) : <option value="open">Enter demo code</option>}
        {active && <option value="end">End demo session</option>}
      </Select>
      {open && !active && <div className="space-y-2" onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); if (code.trim()) { demoSession.load(code); setCode(""); setActive(true); setOpen(false); } } }}>
        <label htmlFor="demo-code">Demo access code</label>
        <Input id="demo-code" type="password" autoComplete="off" value={code} onChange={e => setCode(e.target.value)} required />
        <Button type="button" onClick={() => {
          if (!code.trim()) return;
          demoSession.load(code); setCode(""); setActive(true); setOpen(false);
        }}>Open demo roles</Button>
      </div>}
    </div>
  );
}
