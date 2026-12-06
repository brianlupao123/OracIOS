import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (f) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");

test("dossier client and site selects have associated labels (Field + id)", () => {
  const t = read("components/RecordOfWorkDossier.jsx");
  assert.match(t, /<Field id="dossier-client" label="Select Client">/); assert.match(t, /id="dossier-client"/);
  assert.match(t, /<Field id="dossier-site" label="Mine Site \/ Project"/); assert.match(t, /id="dossier-site"/);
  assert.match(t, /setSelectedSiteId\(""\)/, "site still clears on client change");
});

test("period pack clears site and task when the client changes and scopes sites to the client", () => {
  const t = read("components/PeriodPackPanel.jsx");
  assert.match(t, /client_id: clientId, site: "", dispatch_id: ""/);
  assert.match(t, /sitesForClient\(sites, form\.client_id\)/);
  assert.match(t, /<select id="pp-site"[^>]*disabled=\{!form\.client_id\}/);
});

test("contract schedule form lists only the contract client's equipment and clears it on contract change", () => {
  const t = read("pages/ContractsPage.jsx");
  assert.match(t, /tagsForClient\(tags, contract\?\.client_id, original\?\.equipment_tag_id\)/);
  assert.match(t, /if \(key === "contract_id"\) next\.equipment_tag_id = ""/);
});
