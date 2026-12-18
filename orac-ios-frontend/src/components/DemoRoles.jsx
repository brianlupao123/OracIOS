import Button from "./ui/Button.jsx";
import Input from "./ui/Input.jsx";
import React, { useState } from "react";
import { demoRoles } from "../stagingDemo.js";

export default function DemoRoles({ demo, busy, select }) {
  const [value, setValue] = useState("");
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  function choose(account) {
    if (busy) return;
    const saved = demo.read();
    if (!saved && !value) {
      setNotice("Enter the practice password, then choose a role.");
      return;
    }
    setSelected(account.role);
    setNotice("");
    setValue("");
    select(account.email, saved || value, Boolean(saved));
  }
  return (
    <div className="space-y-3">
      {demo.active ? (
        <div className="flex items-center justify-between gap-2 text-ux-secondary">
          <span>Choose the next role</span>
          <Button type="button" disabled={busy} onClick={demo.clear} className="font-semibold text-orac-accent underline">Lock demo</Button>
        </div>
      ) : (
        <div>
          <label htmlFor="practice-password" className="text-ux-secondary font-semibold">Practice password</label>
          <Input type="password" id="practice-password" autoComplete="off" value={value}
            onChange={e => { setValue(e.target.value); setNotice(""); }} disabled={busy}
            className="mt-1" />
          <p className="mt-2 text-ux-secondary">Enter once, then choose a role. Quick switching lasts up to 10 minutes in this tab. Sign out to clear it.</p>
        </div>
      )}
      <p role="status" className="text-ux-secondary">{busy ? "Signing in as " + selected + "…" : notice}</p>
      <div className="grid grid-cols-2 gap-2">
        {demoRoles.map(account => (
          <Button type="button" key={account.email} disabled={busy} onClick={() => choose(account)}
            className="!px-2 min-h-[44px]">
            {account.role}
          </Button>
        ))}
      </div>
    </div>
  );
}
