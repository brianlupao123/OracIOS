import React, { useRef, useState } from "react";
import Input from "./ui/Input.jsx";
import Select from "./ui/Select.jsx";
import { demoRoles, demoSession } from "../stagingDemo.js";

export default function DemoRoles({ busy, select, onError }) {
  const input = useRef(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(() => demoSession.active());
  async function load(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setLoading(true);
    onError("");
    try {
      if (file.size > 65536) throw new Error();
      demoSession.load(JSON.parse(await file.text()));
      setLoaded(true);
    } catch {
      onError("Choose the staging practice accounts file.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <Input hidden className="!hidden" aria-label="Practice accounts file" ref={input} type="file" accept=".json" onChange={load} />
      <Select
        id="demo-access"
        aria-label="Demo access"
        className="float-left !w-auto !max-w-[48%] !min-h-0 !px-1 !py-0 !text-ux-secondary font-semibold !text-orac-accent"
        value=""
        disabled={busy || loading}
        onChange={event => {
          const choice = event.target.value;
          if (choice === "load") return input.current.click();
          if (choice === "clear") {
            demoSession.clear();
            setLoaded(false);
            return;
          }
          select(choice);
        }}
      >
        <option value="" disabled>Demo access</option>
        {demoRoles.map(({ email, role }) => <option key={email} value={email}>{role}</option>)}
        {loaded && demoSession.active()
          ? <option value="clear">End demo session</option>
          : <option value="load">Load demo accounts</option>}
      </Select>
    </>
  );
}
