// Minimal request/response doubles shared by the Task 05 tests (no Express needed).
export function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    sendStatus(c) { this.statusCode = c; return this; }
  };
}
export function makeReq({ method = "POST", path = "/", body = {}, ip = "1.1.1.1", headers = {}, db, store, user, params = {} } = {}) {
  return { method, path, body, ip, headers, db, store, user, params };
}
// Runs a middleware; returns { res, passed } where passed is true when next() was called.
// SEC-RL-01: a synchronous middleware's call returns undefined, exactly as before -- this branch is
// unchanged for every other caller of this shared helper. Only when a middleware is async (returns a
// Promise, as createPublicEndpointLimits()'s now is) does this return a Promise instead, which the
// caller must await; no existing synchronous test anywhere else using this helper is affected.
export function run(mw, req, res = makeRes()) {
  let passed = false;
  const maybePromise = mw(req, res, () => { passed = true; });
  if (maybePromise && typeof maybePromise.then === "function") {
    return maybePromise.then(() => ({ res, passed }));
  }
  return { res, passed };
}
