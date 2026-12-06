// Local test harness only (not part of the app build). Fictional data.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import SearchableSelect from "../../src/components/SearchableSelect.jsx";
import "../../src/index.css";
function App() {
  const [value, setValue] = useState("gone");
  const [requests, setRequests] = useState(0);
  const [loading, setLoading] = useState(false);
  const options = [{ value: "a", label: "Training Client A" }, { value: "b", label: "Training Client B" }];
  return (<div style={{ padding: 16, maxWidth: 360 }}>
    <label htmlFor="pick">Client</label>
    <SearchableSelect id="pick" ariaLabel="Client" options={options} value={value} onChange={setValue} loading={loading}
      footer={{ label: "Request a new client", onSelect: () => setRequests((n) => n + 1) }} />
    <input id="other" aria-label="Notes" defaultValue="typed text" />
    <p id="req">requests:{requests}</p><p id="val">value:{value}</p>
    <button id="toggle" onClick={() => setLoading((x) => !x)}>toggle loading</button>
  </div>);
}
createRoot(document.getElementById("root")).render(<App />);
