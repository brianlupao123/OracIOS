import React, { useEffect, useRef, useState } from "react";
import { request } from "../../api/client.js";
import { startBadgeScan } from "../../attendanceScanner.js";
import { scannerSupport } from "../../attendanceModel.js";
import Button from "../../components/ui/Button.jsx";
import Field from "../../components/ui/Field.jsx";
import Input from "../../components/ui/Input.jsx";
import Select from "../../components/ui/Select.jsx";
import RegisterTable from "../../components/RegisterTable.jsx";

const columns = [["staff_id","Staff ID"],["name","Employee"],["arrival","In"],["departure","Out"],["status","Status"],["flags","Review"]]
  .map(([key,title]) => ({key,title}));
const endpoint = "/staff-registers/reception";
function acceptPayload(raw) {
  const token = raw.trim().toUpperCase();
  return { ok:/^SID1-[0-9A-F]{20}$/.test(token), token };
}

export default function Reception() {
  const [date,setDate] = useState("");
  const [action,setAction] = useState("in");
  const [data,setData] = useState(null);
  const [message,setMessage] = useState("");
  const [failure,setFailure] = useState("");
  const [busy,setBusy] = useState(false);
  const [scanning,setScanning] = useState(false);
  const [version,refresh] = useState(0);
  const video = useRef(null), stop = useRef(null), generation = useRef(0), saving = useRef(false);
  const code = useRef(null);
  useEffect(() => {
    let current = true;
    setData(null);
    request(endpoint + (date ? "?day=" + date : ""))
      .then(rows => { if (current) setData(rows); })
      .catch(err => { if (current) setFailure(err.message); });
    return () => { current = false; };
  },[date,version]);
  useEffect(() => () => { generation.current++; stop.current?.(); },[]);
  function cancel() {
    generation.current++;
    stop.current?.();
    stop.current = null;
    setScanning(false);
  }
  async function record(raw) {
    if (saving.current) return;
    cancel();
    code.current.value = "";
    setFailure("");
    setMessage("");
    const value = acceptPayload(raw);
    if (!value.ok) return setFailure("Use the QR code on the back of the Staff ID card.");
    saving.current = true;
    setBusy(true);
    try {
      const saved = await request(endpoint,{method:"POST",body:JSON.stringify({action,code:value.token})});
      setMessage(saved.name + (action === "in" ? " signed in at " + saved.arrival : " signed out at " + saved.departure));
    } catch (err) { setFailure(err.message + " Check the list before trying again."); }
    finally { saving.current = false; setBusy(false); refresh(v=>v+1); }
  }
  async function scan() {
    const id = ++generation.current;
    setFailure("");
    setScanning(true);
    try {
      const close = await startBadgeScan({ video:video.current, acceptPayload,
        onToken:token => { if (id === generation.current) void record(token); },
        onUnreadable:() => { if (id === generation.current) setFailure("Scan the QR on the back of the Staff ID card."); }
      });
      if (id === generation.current) stop.current = close;
      else close();
    } catch {
      if (id === generation.current) { cancel(); setFailure("Camera unavailable. Use the card reader."); }
    }
  }
  return <section className="space-y-4">
    <p>Reception records office attendance in Harare time. Job hours and payroll are separate.</p>
    <div className="flex flex-wrap items-end gap-3">
      <Field id="reception-date" label="Review a previous day"><Input id="reception-date" type="date" value={date} disabled={scanning || busy}
        onChange={e=>{setDate(e.target.value); setMessage(""); setFailure("");}} /></Field>
      <Button variant="secondary" disabled={scanning || busy} onClick={()=>{setDate("");setFailure("");refresh(v=>v+1);}}>Refresh today</Button>
    </div>
    {!date && <form className="flex flex-wrap gap-3 items-end" onSubmit={e=>{e.preventDefault(); void record(code.current.value);}}>
      <Field id="reception-type" label="Direction"><Select id="reception-type" value={action} disabled={scanning || busy} onChange={e=>setAction(e.target.value)}>
        <option value="in">Sign in</option><option value="out">Sign out</option></Select></Field>
      <Field id="reception-card" label="Card reader"><Input id="reception-card" type="password" ref={code} autoComplete="off" disabled={busy || scanning} /></Field>
      <Button type="submit" disabled={busy || scanning}>{action === "in" ? "Record arrival" : "Record departure"}</Button>
      {scannerSupport().supported && <Button type="button" variant="secondary" disabled={busy} onClick={scanning ? cancel : scan}>{scanning ? "Stop camera" : "Scan card"}</Button>}
    </form>}
    <video ref={video} muted playsInline hidden={!scanning} className="max-w-full rounded-lg" aria-label="Reception card scanner"/>
    {failure && <p role="alert">{failure}</p>}{message && <p role="status">{message}</p>}
    {data && <><h2>Reception · {data.day}</h2><RegisterTable columns={columns} data={data.visits} keyField="id" download={"reception-"+data.day}/></>}
  </section>;
}
