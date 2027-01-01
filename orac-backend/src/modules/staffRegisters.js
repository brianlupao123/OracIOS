import express from "express";
import { staffCardDay, staffCardVerificationStatus, STAFF_CARD_CODE } from "../staffCardAssets.js";
import { isStaffIdEligible, isValidWorkerRef, normalizeTypedStaffId } from "../workerRef.js";
import { isIsoDate } from "./office-directory/model.js";

const routes = express.Router();
const HR = ["Human Resources", "Admin"];
const STORES = ["Procurement & Stores", "Admin"];
const deny = (res, message, status = 409) => res.status(status).json({ success: false, message });
const send = (res, data) => res.set("Cache-Control", "no-store").json({ success: true, data });
const allowed = roles => (req, res, next) => {
  const actor = req.db.users.find(u => u.id === req.user?.id && u.is_active !== false);
  if (!actor || !roles.includes(actor.role)) return deny(res, "Access denied.", 403);
  res.locals.operator = actor;
  next();
};
const employee = u => u && u.role !== "Client Viewer" && u.is_active !== false && isStaffIdEligible(u);
const current = (db, u, day) => employee(u) && isValidWorkerRef(u.worker_ref) &&
  db.users.filter(p => p.worker_ref === u.worker_ref).length === 1 &&
  (db.staff_employment_records || []).some(r => r.user_id === u.id && r.status === "active" &&
    r.starts_on <= day && (!r.ends_on || r.ends_on >= day));
const clean = v => typeof v === "string" && v.trim().length <= 120 ? v.trim() : "";
const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
export function visitView(row) {
  const weekday = new Date(row.day + "T12:00:00Z").getUTCDay();
  const start = row.arrival && clock.format(new Date(row.arrival));
  const end = row.departure && clock.format(new Date(row.departure));
  const flags = [];
  if (!weekday || weekday === 6) flags.push("Weekend");
  else {
    if (start > "08:00") flags.push("Late arrival");
    if (end && end < (weekday === 5 ? "16:00" : "16:30")) flags.push("Early departure");
  }
  return { id:row.id, day:row.day, name:row.name, staff_id:row.staff_id, arrival:start, departure:end,
    status:row.arrival ? (end ? "Signed out" : "On site") : "No scan", flags:flags.join(", ") };
}
routes.get("/staff-without-number", allowed(HR), (req,res) => send(res, req.db.users
  .filter(u => employee(u) && !u.worker_ref && u.id !== res.locals.operator.id)
  .map(({id,name,role}) => ({id,name,role}))));
routes.get("/reception", allowed(HR), (req,res) => {
  const day = req.query.day ?? staffCardDay();
  if (!isIsoDate(day) || day > staffCardDay()) return deny(res,"Choose today or a previous day.",400);
  const rows = (req.db.reception_visits || []).filter(r => r.day === day);
  return send(res, { day, visits:rows.map(visitView) });
});
routes.post("/reception", allowed(HR), (req,res) => {
  const {db,store} = req;
  const actor = res.locals.operator;
  const now = new Date(), day = staffCardDay(now);
  const { action, code } = req.body ?? {};
  if (!["in","out"].includes(action) || typeof code !== "string" || !STAFF_CARD_CODE.test(code))
    return deny(res,"Choose arrival or departure and scan the Staff ID card.",400);
  if (staffCardVerificationStatus(db,code,now) !== "Valid") return deny(res,"Card unavailable. Check with Admin.");
  const card = db.staff_id_card_assets.find(r => r.issued?.code === code);
  const user = db.users.find(u => u.id === card.user_id);
  if (!current(db,user,day)) return deny(res,"Ask HR to check the active employment record and Staff ID.");
  const visits = db.reception_visits ??= [];
  const open = visits.find(v => v.user_id === user.id && !v.departure);
  if (open && open.day !== day) return deny(res,"An earlier arrival is still open. Ask HR to review it.");
  if (action === "in" && open) return deny(res,"Already signed in.");
  if (action === "out" && !open) return deny(res,"No open arrival for this card.");
  const row = open || { id:store.id("visit"), day, user_id:user.id, name:user.name, staff_id:user.worker_ref };
  const before = open ? {...open} : null;
  if (open) row.departure = now.toISOString();
  else { row.arrival = now.toISOString(); visits.push(row); }
  store.audit(db,actor,"reception_visit",row.id,open ? "RECEPTION_OUT" : "RECEPTION_IN",before,{...row});
  return send(res,visitView(row));
});

const readers = [...STORES,"Management"];
const moves = {
  Available:["Issue","Service","Request disposal"],
  Issued:["Transfer","Return"],
  Maintenance:["Restore","Request disposal"],
  "Awaiting approval":["Approve disposal","Decline disposal"],
  Disposed:[]
};
const view = (a,actor) => ({...a, actions:moves[a.state].filter(m => a.state === "Awaiting approval"
  ? actor.role === "Management" && a.requested_by !== actor.id : STORES.includes(actor.role))});
routes.get("/custody",allowed(readers),(req,res) => send(res,(req.db.custody_assets || []).map(a=>view(a,res.locals.operator))));
routes.post("/custody",allowed(STORES),(req,res) => {
  const { db,store } = req, actor = res.locals.operator;
  const tag = clean(req.body?.tag).toUpperCase(), name = clean(req.body?.name), location = clean(req.body?.location);
  if (!/^[A-Z0-9][A-Z0-9./_-]{0,39}$/.test(tag) || !name || !location)
    return deny(res,"Enter a unique tag, asset name and location.",400);
  const assets = db.custody_assets ??= [];
  if (assets.some(a=>a.tag === tag)) return deny(res,"That tag is already registered.");
  const row = { id:store.id("asset"),tag,name,location,state:"Available",version:1,
    history:[{ action:"Register", at:new Date().toISOString(),actor:actor.id,location }] };
  assets.push(row);
  store.audit(db,actor,"custody_asset",row.id,"ASSET_REGISTERED",null,{tag,name,location});
  return send(res,view(row,actor));
});
routes.post("/custody/:id",allowed(readers),(req,res) => {
  const {db,store} = req, actor = res.locals.operator, {action,version} = req.body ?? {};
  const row = (db.custody_assets || []).find(a=>a.id === req.params.id);
  if (!row) return deny(res,"Asset unavailable.",404);
  if (row.version !== version) return deny(res,"Asset changed. Refresh before continuing.");
  if (!view(row,actor).actions.includes(action)) return deny(res,"This action is unavailable.",403);
  const note = clean(req.body.note);
  const location = row.state === "Awaiting approval" ? row.location : clean(req.body.location);
  if (!location || !note) return deny(res,"Provide a location and reason for this change.",400);
  const before = {state:row.state,staff_id:row.staff_id,location:row.location};
  if (["Issue","Transfer"].includes(action)) {
    const ref = normalizeTypedStaffId(req.body.staff_id);
    const u = db.users.find(p=>p.worker_ref === ref);
    if (!current(db,u,staffCardDay()) || u.id === row.custodian_id) return deny(res,"Choose a different active employee with a valid Staff ID.");
    row.custodian_id = u.id;
    row.staff_id = ref;
    row.state = "Issued";
  } else if (action === "Request disposal") {
    row.previous_state = row.state;
    row.requested_by = actor.id;
    row.state = "Awaiting approval";
  } else {
    row.state = action === "Service" ? "Maintenance" : action === "Approve disposal" ? "Disposed"
      : action === "Decline disposal" ? row.previous_state : "Available";
    delete row.requested_by;
    delete row.previous_state;
    delete row.custodian_id;
    delete row.staff_id;
  }
  row.location = location;
  row.version++;
  const event = {action,actor:actor.id,at:new Date().toISOString(),staff_id:row.staff_id,location,note,state:row.state};
  row.history.push(event);
  store.audit(db,actor,"custody_asset",row.id,"ASSET_MOVED",before,{...event});
  return send(res,view(row,actor));
});
export default routes;
