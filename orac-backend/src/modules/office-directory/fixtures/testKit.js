// Test helpers: fictional users and a direct handler caller. No store, network or provider is touched.
export function makeStore() {
  let n = 0;
  return {
    id: (prefix) => `${prefix}_${String(++n).padStart(4, "0")}`,
    audit(db, actor, entity, id, action, before, after) {
      (db.audit_logs ||= []).push({ actor_id: actor?.id ?? null, entity, id, action, before, after });
    }
  };
}
export const fictionalUser = (id, name, role, staffId, extra = {}) => ({ id, name, role, is_active: true, email: `${id}@example.invalid`, worker_ref: staffId, ...extra });
export const makeDb = (users) => ({ users, audit_logs: [], notifications: [], internal_work_requests: [] });
export function call(handler, { db, store, user, body, params, query }) {
  const req = { db, store, user: { id: user.id }, body: body ?? {}, params: params ?? {}, query: query ?? {} };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } };
  handler(req, res);
  return res;
}
