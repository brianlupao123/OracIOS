import test from "node:test";
import assert from "node:assert/strict";
import { tagClientId, sitesForClient, tagsForClient, childEmptyMessage, clearDependents } from "../src/lib/clientScope.js";

const tag = (id, client, extra = {}) => ({ id, tag_code: id, hierarchy_path: [{ type: "client", id: client }, { type: "mine_site", id: "s" }], ...extra });

test("client id is read from the enriched hierarchy, with a plain client_id fallback", () => {
  assert.equal(tagClientId(tag("t1", "c1")), "c1");
  assert.equal(tagClientId({ client_id: "c2" }), "c2");
  assert.equal(tagClientId({}), null);
});

test("sites and tags are limited to the chosen client and to active records", () => {
  const sites = [{ id: "s1", client_id: "c1" }, { id: "s2", client_id: "c2" }, { id: "s3", client_id: "c1", is_active: false }];
  assert.deepEqual(sitesForClient(sites, "c1").map((s) => s.id), ["s1"]);
  assert.deepEqual(sitesForClient(sites, ""), []);
  const tags = [tag("t1", "c1"), tag("t2", "c2"), tag("t3", "c1", { is_active: false })];
  assert.deepEqual(tagsForClient(tags, "c1").map((t) => t.id), ["t1"]);
  assert.deepEqual(tagsForClient(tags, "c1", "t3").map((t) => t.id), ["t1", "t3"], "saved inactive tag stays visible");
  assert.deepEqual(tagsForClient(tags, "c3"), []);
});

test("empty messages say why", () => {
  assert.match(childEmptyMessage({ parentChosen: false, parentNoun: "client", childCount: 0, childNoun: "equipment" }), /Choose a client first/);
  assert.match(childEmptyMessage({ parentChosen: true, parentNoun: "client", childCount: 0, childNoun: "equipment" }), /No active equipment is registered for this client/);
  assert.equal(childEmptyMessage({ parentChosen: true, parentNoun: "client", childCount: 2, childNoun: "equipment" }), "");
  assert.match(childEmptyMessage({ parentChosen: true, parentNoun: "client", childCount: 0, childNoun: "site", loadFailed: true }), /could not load/);
});

test("clearDependents keeps still-valid values and clears the rest", () => {
  const f = { site: "s1", technician_id: "u1", dispatch_id: "d9" };
  const out = clearDependents(f, ["site", "technician_id", "dispatch_id"], { site: (v) => v === "s1", technician_id: () => true });
  assert.deepEqual(out, { site: "s1", technician_id: "u1", dispatch_id: "" });
});
