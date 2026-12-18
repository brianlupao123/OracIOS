import React from "react";
import Select from "./ui/Select.jsx";
import { demoRoles } from "../stagingDemo.js";

export default function DemoRoles({ busy, select }) {
  return (
    <Select
      id="demo-access"
      aria-label="Demo access"
      className="float-left !w-auto !max-w-[48%] !min-h-0 !px-1 !py-0 !text-ux-secondary font-semibold !text-orac-accent"
      value=""
      disabled={busy}
      onChange={event => select(event.target.value)}
    >
      <option value="" disabled>Demo access</option>
      {demoRoles.map(({ email, role }) => <option key={email} value={email}>{role}</option>)}
    </Select>
  );
}
