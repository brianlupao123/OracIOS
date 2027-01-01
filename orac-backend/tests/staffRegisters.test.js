import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import routes, {visitView} from "../src/modules/staffRegisters.js";
import {snapshotStaffCard,staffCardDay} from "../src/staffCardAssets.js";
import {postEmployment} from "../src/modules/office-directory/controller.js";

async function fixture(t) {
  const db = {users:["Admin","Human Resources","Procurement & Stores","Management","Technician","Sales","Client Viewer"].map((role,i)=>({
    id:"u"+i,role,name:"Practice "+i,is_active:true,worker_ref:"26000"+(i+1)
  })),staff_employment_records:[]};
  let seq=0;
  const audits=[];
  const store = {id:p=>p+(++seq),audit:(_db,actor,type,id,action,before,after)=>audits.push({actor:actor.id,type,id,action,before,after})};
  const app=express();
  app.use(express.json(),(req,res,next)=>{req.db=db;req.store=store;req.user={id:req.get("operator")};next();});
  app.post("/employment",postEmployment);
  app.use(routes);
  const server=app.listen(0,"127.0.0.1");
  await new Promise((resolve,reject)=>server.once("listening",resolve).once("error",reject));
  t.after(()=>server.close());
  const api=async (i,path,body,status=200)=>{
    const r=await fetch("http://127.0.0.1:"+server.address().port+path,{
      method:body?"POST":"GET",headers:{"Content-Type":"application/json",operator:"u"+i},body:body ? JSON.stringify(body) : undefined
    });
    const result=await r.json();
    assert.equal(r.status,status,result.message);
    return result.data;
  };
  return {db,api,audits};
}

test("HR confirmation assigns an ID once and leaves pay reference and issue authority alone",async t=>{
  const {db,api,audits}=await fixture(t);
  const u=db.users[4];
  delete u.worker_ref;
  u.employee_code="legacy";
  assert.deepEqual((await api(1,"/staff-without-number")).map(p=>p.id),[u.id]);
  await api(5,"/staff-without-number",null,403);
  const record={user_id:u.id,starts_on:"2025-01-01",status:"active"};
  const added=await api(1,"/employment",record,201);
  assert.match(added.staff_id,/^[0-9]{6}$/);
  await api(1,"/employment",record,409);
  assert.equal(u.employee_code,"legacy");
  assert.equal(u.worker_ref,added.staff_id);
  assert.equal(db.staff_id_card_assets,undefined);
  assert.equal(audits.filter(a=>a.action==="STAFF_ID_ASSIGNED").length,1);
  await api(1,"/employment",{...record,user_id:"u1"},403);
});

test("Reception requires current employment and a current card, with no scan code in history",async t=>{
  const {db,api,audits}=await fixture(t);
  snapshotStaffCard(db,"u5");
  const scan={action:"in",code:db.staff_id_card_assets[0].issued.code};
  await api(5,"/reception",scan,403);
  await api(1,"/reception",scan,409);
  await api(1,"/employment",{user_id:"u5",status:"active",starts_on:"2025-01-01"},201);
  await api(1,"/reception",scan);
  await api(1,"/reception",scan,409);
  snapshotStaffCard(db,"u5");
  await api(1,"/reception",{...scan,action:"out"},409);
  const out={action:"out",code:db.staff_id_card_assets[0].issued.code};
  await api(0,"/reception",out);
  await api(0,"/reception",out,409);
  const result=await api(1,"/reception");
  assert.equal(result.visits.length,1);
  assert.equal(result.day,staffCardDay());
  assert.equal(result.visits[0].status,"Signed out");
  assert.ok(!JSON.stringify({audits,result}).includes("SID1-"));
  db.staff_employment_records[0].status="suspended";
  await api(1,"/reception",{...out,action:"in"},409);
  await api(6,"/reception",null,403);
  assert.equal(db.field_worksheets,undefined);
});

test("Reception uses Harare working hours and Friday closing",()=>{
  const row={day:"2026-12-18",arrival:"2026-12-18T06:00:00Z",departure:"2026-12-18T14:00:00Z"};
  assert.equal(visitView(row).flags,"");
  assert.equal(visitView({...row,day:"2026-12-17",arrival:"2026-12-17T06:01:00Z"}).flags,"Late arrival, Early departure");
});

test("One asset, one holder, independent disposal and preserved transfer history",async t=>{
  const {api,db}=await fixture(t);
  for(const user_id of ["u4","u5"]) await api(1,"/employment",{user_id,starts_on:"2025-01-01",status:"active"},201);
  const item={tag:"tool-12",name:"Torque wrench",location:"Workshop"};
  const row=await api(2,"/custody",item);
  await api(2,"/custody",{...item,tag:" TOOL-12 "},409);
  await api(6,"/custody",null,403);
  const path="/custody/"+row.id;
  const move=(version,action,staff_id)=>({version,action,staff_id,location:"Workshop",note:"Service check"});
  await api(2,path,move(1,"Issue","260005"));
  await api(2,path,move(1,"Issue","260006"),409);
  await api(2,path,move(2,"Transfer","260005"),409);
  await api(2,path,move(2,"Transfer","260006"));
  await api(2,path,move(3,"Return"));
  await api(2,path,move(4,"Service"));
  await api(2,path,move(5,"Request disposal"));
  await api(2,path,move(6,"Approve disposal"),403);
  assert.equal((await api(3,path,move(6,"Decline disposal"))).state,"Maintenance");
  await api(2,path,move(7,"Restore"));
  await api(2,path,move(8,"Request disposal"));
  const disposed=await api(3,path,move(9,"Approve disposal"));
  assert.equal(disposed.history.length,10);
  assert.deepEqual(disposed.actions,[]);
  assert.equal(db.custody_assets.length,1);
});
