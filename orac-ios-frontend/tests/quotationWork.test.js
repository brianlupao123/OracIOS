import test from "node:test";
import assert from "node:assert/strict";
import { quoteWorkCounts, groupWork } from "../src/features/dashboard/workQueue.js";
import { ROLE_DASHBOARDS, getDashboardActions } from "../src/features/dashboard/roleDashboardModel.js";
import { indexLines, createdDay, quotationColumns, quoteAmount, selectQuotes } from "../src/lib/quotationRegister.js";
import { listCsv } from "../src/listDownload.js";
const user = { role: "Sales", id: "me" };
const records = [
  { id: "mine", status: "Sent", sent_by: "me", created_at: "2026-12-31T22:00:00Z" },
  { id: "colleague", status: "Sent", sent_by: "other", created_at: "2026-12-31T21:59:59Z" },
  { id: "large", status: "Sent", total_amount: 6000 },
  { id: "discount", status: "Sent", discount_percent: 2 },
  { id: "open", status: "Draft", quote_number:"Q-2" },
  { id: "revised", status: "Draft", revision_of_quote_id:"open", quote_number:"Q-10" },
  { id: "waiting", status: "Approved_Pending_PO" }
];
test("dashboard reviews and register apply identical independent approval rules", () => {
  for (const role of ["Admin","Management","Sales"]) {
    const actor = {...user,role};
    const result = selectQuotes(records, {user:actor,view:"review"});
    assert.equal(quoteWorkCounts(records,actor).reviewQuotes,result.length);
    if (role === "Sales") assert.deepEqual(result.map(q=>q.id),["colleague"]);
    else assert.equal(result.length,4);
  }
});
test("Sales tasks follow status changes, never clicks or notification dismissal", () => {
  const items = ROLE_DASHBOARDS.Sales.needsYou;
  const initial = groupWork(items,quoteWorkCounts(records,user));
  assert.equal(initial.active.length,2);
  assert.equal(initial.waiting.length,1);
  assert.equal(groupWork(items,quoteWorkCounts([],user)).cleared.length,3);
  assert.equal(groupWork(items,{}).unknown.length,3);
  assert.equal(groupWork(items,{draftQuotes:-1,pending_po:"0",reviewQuotes:null}).cleared.length,0);
});
test("every accessible action remains reachable once across all 12 roles", () => {
  assert.equal(Object.keys(ROLE_DASHBOARDS).length,12);
  for (const [role,model] of Object.entries(ROLE_DASHBOARDS)) {
    const items=getDashboardActions(role,[...model.needsYou,...model.next],{attendance:true});
    const groups=groupWork(items,Object.fromEntries(items.map(item=>[item.count,1])));
    assert.deepEqual(Object.values(groups).flat().map(x=>x.id).sort(),items.map(x=>x.id).sort());
    assert.ok(groups.active.every(x=>x.count && x.count!=="dispatches"));
  }
});
test("Harare calendar, revision, exact record and number order filters leave input intact", () => {
  assert.equal(createdDay(records[0]),"2027-01-01");
  assert.deepEqual(selectQuotes(records,{from:"2027-01-01",to:"2027-01-01"}).map(q=>q.id),["mine"]);
  assert.deepEqual(selectQuotes(records,{status:"Draft", order:"number"}).map(q=>q.id),["open","revised"]);
  assert.deepEqual(selectQuotes(records,{view:"revisions"}).map(q=>q.id),["revised"]);
  assert.deepEqual(selectQuotes(records,{record:"unavailable"}),[]);
  assert.equal(records[0].id,"mine");
});
test("download has only register fields, correct currency, cents, no private content, and complete selection", () => {
  const rows = Array.from({length:19},(_,i)=>({id:"Q-"+i,currency:"ZAR", grand_total_cents:1501, notes:"private-data", status:"Draft"}));
  const idx=indexLines([{quotation_id:"Q-1",quantity:2,unit_price:3}]);
  const csv=listCsv(quotationColumns(()=>"Client",id=>idx.get(id)||[]),selectQuotes(rows,{status:"Draft"}));
  assert.match(csv,/Q-18/);
  assert.match(csv,/ZAR/);
  assert.match(csv,/15.01/);
  assert.doesNotMatch(csv,/private-data/);
  assert.equal(quoteAmount({},[]),null);
  assert.equal(quoteAmount({total_amount:0},[]),0);
  assert.equal(quoteAmount({},idx.get("Q-1")),6);
});

import { searchRegister, cardState } from "../src/lib/registerSearch.js";
test("register search uses approved fields only and leaves hidden HR notes unsearchable", () => {
  const rows = [{name:"Worker A",type:"Contractor",note:"secret"}];
  const columns = ["name","type"].map(key => ({value: row => row[key]}));
  assert.deepEqual(searchRegister(rows,columns,"contract WORKER"),rows);
  assert.deepEqual(searchRegister(rows,columns,"secret"),[]);
  assert.equal(searchRegister(rows,columns," "),rows);
});
test("staff card queues classify only eligible active employees", () => {
  const staff={role:"Sales",is_active:true,staff_id_eligible:true};
  assert.equal(cardState(staff),"Missing staff ID");
  assert.equal(cardState({...staff,worker_ref:"A"}),"Awaiting issue");
  assert.equal(cardState({...staff,worker_ref:"A",staff_id_card_issued:true}),"Issued");
  assert.equal(cardState({...staff,is_active:false}),null);
  assert.equal(cardState({...staff,role:"Client Viewer"}),null);
});
