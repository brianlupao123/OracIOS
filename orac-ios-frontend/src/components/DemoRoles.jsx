import React from "react";
import Button from "./ui/Button.jsx";
import { demoRoles } from "../stagingDemo.js";

export default function DemoRoles({ demo, busy, select, email }) {
  return (
    <section aria-labelledby="practice-title" className="min-w-0 space-y-3 border-t border-orac-border pt-4 md:border-l md:border-t-0 md:pl-6 md:pt-0">
      <h2 id="practice-title" className="text-ux-section font-bold">Staging practice roles</h2>
      <p className="text-ux-secondary text-orac-text-secondary" aria-live="polite">
        {demo.active
          ? "Choose a role to fill both fields and sign in."
          : "Enter the practice password above or beside this list, then select a role to sign in. Quick switching lasts up to 10 minutes."}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {demoRoles.map(account => (
          <Button key={account.email} type="button" disabled={busy}
            variant={email === account.email ? "primary" : "secondary"}
            onClick={() => select(account.email)} className="!px-2 min-h-[44px]">
            {account.role}
          </Button>
        ))}
      </div>
      {demo.active && <Button variant="link" disabled={busy} onClick={demo.clear}>Lock demo</Button>}
    </section>
  );
}
