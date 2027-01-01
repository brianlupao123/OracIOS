import React, { useEffect, useState } from "react";
import { request } from "../api/client.js";
import RegisterTable from "./RegisterTable.jsx";
import Button from "./ui/Button.jsx";
import Input from "./ui/Input.jsx";
import Field from "./ui/Field.jsx";
import Select from "./ui/Select.jsx";

const endpoint = "/staff-registers/custody";
const columns = [["tag","Tag"],["name","Asset"],["location","Location"],["staff_id","Staff ID"],["state","Status"]]
  .map(([key,title])=>({key,title}));

export default function AssetRegister({user}) {
  const [rows,setRows] = useState(null);
  const [edit,setEdit] = useState(null);
  const [form,setForm] = useState({});
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [revision,refresh] = useState(0);
  useEffect(()=>{
    let active = true;
    setRows(null);
    request(endpoint).then(result=>{if (active) setRows(result);})
      .catch(err=>{if (active) setError(err.message);});
    return ()=>{active=false;};
  },[revision]);
  function begin(row) {
    setEdit(row);
    setError("");
    setForm(row ? {action:row.actions[0],version:row.version,location:row.location} : {});
  }
  function field(key,label) {
    return <Field id={"asset-"+key} label={label}><Input id={"asset-"+key} required maxLength={key==="tag"?40:120}
      value={form[key]||""} onChange={e=>setForm({...form,[key]:e.target.value})}/></Field>;
  }
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request(endpoint+(edit.id ? "/"+encodeURIComponent(edit.id) : ""),{method:"POST",body:JSON.stringify(form)});
      begin(null);
      refresh(v=>v+1);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  const decisions=edit?.state==="Awaiting approval";
  return <section className="space-y-4">
    <div className="flex flex-wrap gap-3 items-center">
      <h2 className="font-semibold">Reusable tools and equipment</h2>
      {user.role!=="Management" && <Button disabled={busy || !!edit} onClick={()=>begin({actions:[]})}>Register asset</Button>}
      <Button variant="secondary" disabled={busy} onClick={()=>{begin(null);refresh(v=>v+1);}}>Refresh</Button>
    </div>
    <p>Keep consumables in stock and vehicles in Fleet. Use a separate tag for each reusable item.</p>
    {error && <p role="alert">{error}</p>}
    {edit && <div className="rounded-lg border p-4 space-y-3">
      <h3 className="font-semibold">{edit.id ? edit.tag+" · "+edit.name : "New asset"}</h3>
      {edit.history && <details open={decisions}><summary>History ({edit.history.length})</summary>
        <ol>{edit.history.map((h,i)=><li key={i}>{new Date(h.at).toLocaleString("en-GB",{timeZone:"Africa/Harare"})} · {h.action} · {h.location} {h.staff_id} {h.note}</li>)}</ol>
      </details>}
      {(!edit.id || edit.actions.length>0) && <form className="grid gap-3 sm:grid-cols-2" onSubmit={save}>
        {!edit.id ? <>{field("tag","Tag")}{field("name","Asset name")}</> : <>
          <Field id="asset-action" label="Action"><Select id="asset-action" value={form.action} onChange={e=>setForm({...form,action:e.target.value,staff_id:""})}>
            {edit.actions.map(a=><option key={a}>{a}</option>)}
          </Select></Field>
          {["Issue","Transfer"].includes(form.action) && field("staff_id","Receiving employee’s Staff ID")}
          {field("note","Reason")}
        </>}
        {!decisions && field("location","Location")}
        <Button type="submit" disabled={busy}>{edit.id ? "Confirm · "+form.action : "Save asset"}</Button>
      </form>}
      <Button variant="secondary" disabled={busy} onClick={()=>begin(null)}>Close</Button>
    </div>}
    {rows && <RegisterTable keyField="id" data={rows} download="equipment" columns={[...columns,
      {key:"actions",title:"Record",render:(_,row)=><Button variant="secondary" disabled={busy || !!edit} onClick={()=>begin(row)}>{row.actions.length?"Manage":"History"}</Button>}]}/>}
  </section>;
}
