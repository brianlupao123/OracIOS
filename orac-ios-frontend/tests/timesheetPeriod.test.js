import test from "node:test";
import assert from "node:assert/strict";
import { timesheetRange, commercialLabels } from "../src/lib/timesheetPeriod.js";
test("Harare date selections include Sunday, leap day and the year boundary",()=>{
  assert.deepEqual(timesheetRange("2027-01-03","week"),["2026-12-28","2027-01-03"]);
  assert.deepEqual(timesheetRange("2028-02-09","month"),["2028-02-01","2028-02-29"]);
  assert.equal(timesheetRange("2027-02-30","week"),null);
});
test("only join client and quotation names from the available lists",()=>{
  const jobs=[{id:"a",quotation_id:"q"},{id:"b",quotation_id:"q"},{id:"c",quotation_id:"missing"}];
  const quotes=[{id:"q",quote_number:"Q-1",client_id:"customer"}];
  const labels=commercialLabels(jobs,quotes,[{id:"customer",name:"Example"}]);
  assert.equal(labels.get("a").client,"Example");
  assert.equal(labels.get("b").quote,"Q-1");
  assert.equal(labels.has("c"),false);
  assert.equal(commercialLabels(jobs,quotes,[]).get("a").client,"Client not in your list");
});
