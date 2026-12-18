import test from "node:test";
import assert from "node:assert/strict";
import { handleAuditForNotifications } from "../src/notifications.js";
import { authoriseOfficeReport } from "../src/services/officeMonthlyReports.js";

test("routed notice goes only to a current appointee with the recipient role", () => {
  const users = ["current","other","suspended","different","sender"].map(id=>({id,is_active:true,role:id==="different"?"Sales":"Finance"}));
  const db = { users, notifications:[], internal_work_requests:[{id:"request",office_id:"one"}],
    office_appointments:users.map(u=>({user_id:u.id,office_id:u.id==="other"?"two":"one",starts_on:"2020-01-01",ends_on:null})),
    staff_employment_records:[{user_id:"suspended",status:"suspended",starts_on:"2020-01-01"}] };
  const event = {id:"a",entity_id:"request",action:"INTERNAL_WORK_REQUEST_CREATED",new_values:{recipient_role:"Finance",created_by_user_id:"sender"}};
  for(let i=0;i<2;i++) handleAuditForNotifications(db,event,{workRequestNotifications:true});
  assert.deepEqual(db.notifications.map(n=>n.user_id),["current"]);
  assert.deepEqual(db.notifications[0].target_roles,[]);
});
test("a dated appointment alone cannot restore suspended or ended office access", () => {
  const actor={id:"user",is_active:true,role:"Finance"};
  const row={user_id:actor.id,office_id:"one",starts_on:"2026-01-01"};
  const directory={offices:[{id:"one",active:true}],appointments:[row]};
  for(const status of ["suspended","ended","active"]) {
    directory.employment=[{...row,status}];
    assert.equal(authoriseOfficeReport({actor,officeId:"one",directory,now:new Date("2026-12-18")}).ok,status==="active");
  }
});
