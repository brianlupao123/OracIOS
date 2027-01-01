import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { screenReadCollections, screenReadProjection } from "../src/screenReadProjection.js";
import { createStore } from "../src/postgresStore.js";
import { persistenceMiddleware } from "../src/persistenceMiddleware.js";
import { normalizeDb } from "../src/store.js";
import { getRoleDashboardSummary } from "../src/controllers/dashboardController.js";
import { getNotifications } from "../src/controllers/notificationController.js";
import { DESTINATIONS } from "../src/notificationDestinations.js";

const roles = ["Admin","Management","Sales","Finance","Operations","Supervisor","Technician",
  "Client Viewer","Procurement & Stores","Fleet & Facilities","HSE & Quality","Human Resources"];
function fixture() {
  const db = {};
  for (const name of new Set([...screenReadCollections("dashboard"), ...screenReadCollections("notifications")])) db[name] = [];
  db.users = roles.map((role, i) => ({ id: "u"+i, role, name: "Person "+i, is_active: true,
    client_id: role === "Client Viewer" ? "c1" : null }));
  db.client_job_feedbacks = [
    {id:"public",source:"PUBLIC_QR",client_id:"c1",nps_score:0,triage_required:true,triage_status:"PENDING_REVIEW"},
    {id:"private",client_id:"c1",nps_score:9,rating_stars:5},
    {id:"other",client_id:"c2",nps_score:1,rating_stars:1}
  ];
  db.clients = [{id:"c1",primary_sales_owner_id:"u2",account_team_user_ids:[]}];
  db.quotes = [{id:"q1",client_id:"c1",status:"Draft",is_predictive_iot_trigger:true}];
  db.dispatch_cards = [{id:"d1",quotation_id:"q1",assigned_supervisor_id:"u5"}];
  db.field_worksheets = [{id:"w1",dispatch_card_id:"d1",supervisor_id:"u5",technician_id:"u6",status:"Submitted"}];
  const now = Date.now();
  db.internal_meetings = [{id:"m1",status:"scheduled",scheduled_at:new Date(now+86400000).toISOString(),attendee_ids:["u2"],organizer_id:"u0"}];
  db.virtual_technical_surveys = [{id:"s1",status:"SCHEDULED",scheduled_at:new Date(now+86400000).toISOString(),host_specialist_id:"u2",client_id:"c1"}];
  db.notifications = [];
  for (const [kind,spec] of Object.entries(DESTINATIONS)) {
    const id = kind === "quote" ? "q1" : kind === "dispatch_card" ? "d1" : kind === "worksheet" ? "w1" : "id_"+kind;
    if (!["quote","dispatch_card","worksheet"].includes(kind)) db[spec.collection].push({
      id,client_id:"c1",quotation_id:"q1",dispatch_card_id:"d1",supervisor_id:"u5",
      technician_id:"u6",created_by_user_id:"u2",recipient_role:"Sales"
    });
    db.notifications.push({id:"n_"+kind,type:"ordinary",title:kind,message:"example",
      created_at:new Date(now-1000).toISOString(),target_roles:roles,client_id:"c1",destination:{kind,id}});
  }
  db.notifications.push(
    {id:"meeting",booking_notice:true,entity_type:"internal_meeting",entity_id:"m1",type:"meeting_invite",created_at:new Date(now-1000).toISOString()},
    {id:"survey",booking_notice:true,entity_type:"virtual_technical_survey",entity_id:"s1",type:"survey_assignment",user_id:"u2",created_at:new Date(now-1000).toISOString()},
    {id:"private",user_id:"u6",target_roles:roles,created_at:new Date(now-1000).toISOString()}
  );
  return db;
}
function projected(db, name) {
  return Object.fromEntries(screenReadCollections(name).filter(key => Object.hasOwn(db,key)).map(key => [key,structuredClone(db[key])]));
}
function invoke(handler, db, user, name) {
  const reads = new Set();
  const tracked = new Proxy(db,{get(target,key,receiver) {
    if (typeof key === "string") reads.add(key);
    return Reflect.get(target,key,receiver);
  }});
  let body, status = 200;
  const res = { status(n) { status=n; return this; }, json(v) { body=v; return this; } };
  handler({db:tracked,user},res);
  assert.equal(status,200,name+" returned an error");
  assert.equal(body?.success,true,name+" did not return success");
  for (const key of reads) assert.ok(screenReadCollections(name).includes(key),name+" missing "+key);
  if (body?.timestamp) delete body.timestamp;
  return {status,body};
}
for (const name of ["dashboard","notifications"]) {
  test(name+" projection matches complete data for all roles and linked notifications", () => {
    const data = fixture();
    const handler = name === "dashboard" ? getRoleDashboardSummary : getNotifications;
    for (const user of data.users) {
      const full = normalizeDb(structuredClone(data),{seedDemoRecords:false});
      const part = normalizeDb(projected(data,name),{seedDemoRecords:false});
      assert.deepEqual(invoke(handler,part,user,name),invoke(handler,full,user,name),user.role);
    }
  });
}
test("only explicitly enabled GET routes are projected", () => {
  const env = {ORAC_SCOPED_SCREEN_READS:"true"};
  assert.equal(screenReadProjection("GET","/dashboard/role-summary",env),"dashboard");
  assert.equal(screenReadProjection("GET","/notifications",env),"notifications");
  assert.equal(screenReadProjection("POST","/notifications/read-all",env),null);
  assert.equal(screenReadProjection("GET","/notifications/extra",env),null);
  assert.equal(screenReadProjection("GET","/notifications",{}),null);
  assert.equal(screenReadCollections("unknown"),null);
});
test("SQL uses a parameterized collection list and locked reads stay complete", async () => {
  const calls=[];
  const client={ async query(sql,params) { calls.push({sql,params}); return {rowCount:1,rows:[{data:{users:[]}}]}; }, release(){} };
  const store=createStore(null,{async connect(){return client;}});
  await store.read({lock:false,projection:"dashboard"});
  assert.match(calls[0].sql,/jsonb_object_agg/);
  assert.deepEqual(calls[0].params[0],screenReadCollections("dashboard"));
  const result=await store.read({lock:true,projection:"notifications"});
  assert.ok(calls.some(c=>c.sql==="SELECT data FROM store WHERE id = 'main' FOR UPDATE"));
  await store.release(result.release);
});
test("middleware forwards scoped reads only with the flag enabled", async () => {
  const previous=process.env.ORAC_SCOPED_SCREEN_READS;
  try {
    async function capture(method,path) {
      let options;
      const store={async read(o){options=o;return {db:{},release:null};},async release(){}};
      const res=new EventEmitter(); res.json=res.send=res.end=()=>res;
      await persistenceMiddleware(store)({method,path},res,()=>{});
      return options;
    }
    process.env.ORAC_SCOPED_SCREEN_READS="true";
    assert.equal((await capture("GET","/notifications")).projection,"notifications");
    assert.equal((await capture("GET","/dashboard/role-summary")).projection,"dashboard");
    assert.deepEqual(await capture("POST","/notifications/read-all"),{lock:true});
    assert.deepEqual(await capture("GET","/quotes"),{lock:false});
    delete process.env.ORAC_SCOPED_SCREEN_READS;
    assert.deepEqual(await capture("GET","/notifications"),{lock:false});
  } finally {
    if(previous===undefined) delete process.env.ORAC_SCOPED_SCREEN_READS;
    else process.env.ORAC_SCOPED_SCREEN_READS=previous;
  }
});
