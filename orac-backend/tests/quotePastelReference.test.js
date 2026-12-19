// The official Pastel quotation number (QU…) linked beside ORAC's own number. Fictional data, real controller.
import test from "node:test";
import assert from "node:assert/strict";
import { recordPastelQuoteReference } from "../src/controllers/quoteController.js";
import { RecordPastelQuoteReferenceSchema } from "../src/schemas.js";

const person = (id, role) => ({ id, name: id, role, is_active: true });
function world() {
  const db = {
    users: [person("u_sales", "Sales"), person("u_sales2", "Sales"), person("u_fin", "Finance"), person("u_admin", "Admin"), person("u_ops", "Operations"), person("u_client", "Client Viewer")],
    clients: [{ id: "c1", name: "Fictional Mine", primary_sales_owner_id: "u_sales" }],
    quotes: [
      { id: "q1", quote_number: "Q-0001", client_id: "c1", prepared_by: "u_sales", status: "Sent" },
      { id: "q2", quote_number: "Q-0002", client_id: "c1", prepared_by: "u_sales", status: "Draft" },
      { id: "q3", quote_number: "Q-0003", client_id: "c1", prepared_by: "u_sales", status: "Cancelled", pastel_reference: "QU110900" }
    ],
    audit_logs: []
  };
  const store = { audit: (d, actor, type, id, action, before, after) => d.audit_logs.push({ action, actor: actor.id, before: before?.pastel_reference ?? null, after: after?.pastel_reference ?? null }) };
  const call = (userId, id, body) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    try { recordPastelQuoteReference({ db, store, user: { id: userId }, params: { id }, body: RecordPastelQuoteReferenceSchema.parse(body) }, res); }
    catch (error) { res.code = error.status || 500; res.body = { message: error.message }; }
    return res;
  };
  return { db, call };
}

test("Sales links the Pastel number; ORAC keeps its own number and the change is audited", () => {
  const { db, call } = world();
  const saved = call("u_sales", "q1", { pastel_reference: " qu110703 " });
  assert.equal(saved.code, 200);
  assert.deepEqual([db.quotes[0].quote_number, db.quotes[0].pastel_reference, db.quotes[0].pastel_reference_recorded_by], ["Q-0001", "QU110703", "u_sales"]);
  assert.equal(call("u_sales", "q1", { pastel_reference: "QU110703" }).body.idempotent_replay, true, "the same number again changes nothing");
  assert.deepEqual(db.audit_logs, [{ action: "QUOTE_PASTEL_REFERENCE_RECORDED", actor: "u_sales", before: null, after: "QU110703" }]);
});

test("one Pastel number links to one live quotation; a cancelled one does not hold it", () => {
  const { db, call } = world();
  call("u_sales", "q1", { pastel_reference: "QU110703" });
  const clash = call("u_admin", "q2", { pastel_reference: "qu110703" });
  assert.deepEqual([clash.code, clash.body.code, clash.body.message], [409, "PASTEL_REFERENCE_IN_USE", "QU110703 is already linked to Q-0001."]);
  assert.equal(call("u_admin", "q2", { pastel_reference: "QU110900" }).code, 200, "the cancelled quotation's number can be reused");
  assert.equal(db.quotes[1].pastel_reference, "QU110900");
});

test("Finance and Admin may record or remove it; other roles and other Sales people may not", () => {
  const { db, call } = world();
  assert.equal(call("u_fin", "q1", { pastel_reference: "QU1" }).code, 200);
  assert.equal(call("u_admin", "q1", { pastel_reference: null }).code, 200);
  assert.equal(db.quotes[0].pastel_reference, null);
  assert.equal(db.audit_logs.at(-1).action, "QUOTE_PASTEL_REFERENCE_REMOVED");
  for (const id of ["u_ops", "u_client"]) assert.equal(call(id, "q1", { pastel_reference: "QU2" }).code, 403, id);
  assert.equal(call("u_sales2", "q1", { pastel_reference: "QU2" }).code, 404, "another Sales person's client");
  assert.equal(call("u_sales", "q_missing", { pastel_reference: "QU2" }).code, 404);
});

test("the request accepts only a short plain reference", () => {
  for (const bad of [{ pastel_reference: "" }, { pastel_reference: "QU<script>" }, { pastel_reference: "Q".repeat(41) }, { pastel_reference: "QU1", quote_number: "X" }]) {
    assert.equal(RecordPastelQuoteReferenceSchema.safeParse(bad).success, false, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(RecordPastelQuoteReferenceSchema.safeParse({ pastel_reference: "QU 110/703-A" }).success, true);
});
