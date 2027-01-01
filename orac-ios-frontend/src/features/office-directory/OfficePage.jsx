import Reception from "./Reception.jsx";
import TabNav from "../../components/TabNav.jsx";
import Input from "../../components/ui/Input.jsx";
import Select from "../../components/ui/Select.jsx";
import Button from "../../components/ui/Button.jsx";
import React, { useEffect, useState } from "react";
import { request } from "../../api/client.js";
import { officeApi } from "./client.js";
import HrEmploymentPanel from "./HrEmploymentPanel.jsx";
import OfficeMonthlyReportPanel from "../office-operations/OfficeMonthlyReportPanel.jsx";

const base = "/office-operations";
const bills = base + "/finance-due-items";
const loadReport = ({officeId,month}) => request(base+"/reports/monthly?"+new URLSearchParams({office_id:officeId,month}));
const field = "min-h-11 w-full rounded border px-2";
const button = "min-h-11 rounded bg-orac-accent-strong px-4 text-white disabled:opacity-50";

function Bills({ offices }) {
  const [rows,setRows] = useState([]);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  useEffect(() => { request(bills).then(setRows).catch(e=>setNotice(e.message)); },[]);
  async function save(event,row) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    setBusy(true);
    try {
      const saved = await request(row ? bills+"/"+encodeURIComponent(row.id)+"/state" : bills, {method:"POST",body:JSON.stringify(body)});
      setRows(old => [saved,...old.filter(item=>item.id!==saved.id)]);
      form.reset();
      setNotice("Bill saved.");
    } catch(e) { setNotice(e.message); } finally {setBusy(false);}
  }
  return <>
    <p>Track expenses and subscriptions. Changing the status here does not send money.</p>
    {notice && <p role="status">{notice}</p>}
    {offices.length ? <form onSubmit={e=>save(e)} className="grid gap-3 sm:grid-cols-2">
      <label>Office<Select required className={field} name="officeId"><option value="">Select office</option>{offices.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</Select></label>
      <label>Type<Select name="kind" className={field}><option value="expense">Expense</option><option value="subscription">Subscription</option></Select></label>
      {[["supplier","Supplier"],["title","Description"],["dueDate","Due date","date"],["currency","Currency"],["amount","Amount","number"]].map(([name,label,type])=><label key={name}>{label}<Input className={field} required name={name} type={type||"text"} step={type==="number"?"0.01":undefined} min={type==="number"?"0.01":undefined} pattern={name==="currency"?"[a-zA-Z]{3}":undefined}/></label>)}
      <Button type="submit" disabled={busy} className={button}>Add bill</Button>
    </form> : <p>Ask Admin to register an office before adding a bill.</p>}
    {rows.map(row=><form className="flex flex-wrap items-center gap-3 border-t py-3" key={row.id} onSubmit={e=>save(e,row)}>
      <strong>{row.supplier} · {row.title}</strong><span>{row.currency} {(row.amount_minor/100).toFixed(2)} · Due {row.due_date} · {row.state}</span>
      <Select aria-label="New status" required name="state"><option value="">Change status</option>{row.state==="open"?<><option value="paid">Paid</option><option value="cancelled">Cancelled</option></>:<option value="open">Reopen</option>}</Select>
      <label>Reason <Input className="border p-2" required name="reason" maxLength={300}/></label>
      <Button type="submit" disabled={busy} className={button}>Update status</Button>
    </form>)}
  </>;
}

export default function OfficePage({path}) {
  const [tab,setTab]=useState("records");
  const [offices,setOffices]=useState(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    if(path==="/employment") return;
    const load = path==="/bills" ? officeApi.directory().then(d=>d.offices) : request(base+"/reports/offices");
    load.then(setOffices).catch(e=>setError(e.message));
  },[path]);
  return <section className="space-y-4 rounded-lg border bg-orac-surface p-5 text-orac-text-primary">
    <h1 className="text-xl font-bold">{{"/employment":"Employment records","/bills":"Bills due","/office-report":"Monthly office report"}[path]}</h1>
    {path==="/employment"? <>
      <TabNav label="Employment sections" tabs={[{id:"records",label:"Staff records"},{id:"reception",label:"Reception"}]} activeId={tab} onChange={setTab}/>
      <div role="tabpanel" id={"panel-"+tab} aria-labelledby={"tab-"+tab}>
        {tab==="reception" ? <Reception/> : <HrEmploymentPanel api={officeApi}/>}
      </div></> : error ? <p role="alert">{error}</p> : !offices ? <p>Loading offices…</p> :
      path==="/bills"? <Bills offices={offices}/> : offices.length ? <OfficeMonthlyReportPanel offices={offices} load={loadReport}/> : <p>No office reports are available for your current appointments.</p>}
  </section>;
}
