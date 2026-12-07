import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("API client exposes customerDeliveries CRUD, POD verification, correction, and void methods", () => {
  const client = read("src/api/client.js");
  assert.match(client, /export const customerDeliveries = \{/);
  assert.match(client, /\/customer-deliveries\/\$\{encodeURIComponent\(id\)\}\/verify/);
  assert.match(client, /\/customer-deliveries\/\$\{encodeURIComponent\(id\)\}\/attachments/);
  assert.match(client, /\/customer-deliveries\/\$\{encodeURIComponent\(id\)\}\/correct/);
  assert.match(client, /\/customer-deliveries\/\$\{encodeURIComponent\(id\)\}\/void/);
});

test("CustomerDeliveryPanel uses shared UI components and enforces verified POD gating", () => {
  const panel = read("src/components/CustomerDeliveryPanel.jsx");
  assert.match(panel, /import Button from "\.\/ui\/Button\.jsx"/);
  assert.match(panel, /import Badge from "\.\/ui\/Badge\.jsx"/);
  assert.match(panel, /import Field from "\.\/ui\/Field\.jsx"/);
  assert.match(panel, /customerDeliveries\.verify/);
  assert.match(panel, /customerDeliveries\.attachProof/);
  assert.match(panel, /customerDeliveries\.openAttachment/);
  assert.match(panel, /customerDeliveries\.voidDelivery/);
  assert.match(panel, /max 5 MiB/);
  assert.match(panel, /exceeds the 5 MiB limit/);
  assert.match(panel, /Only verified POD deliveries count/);
  assert.match(read("src/components/FinanceOpenOrdersPanel.jsx"), /CustomerDeliveryPanel/);
});
