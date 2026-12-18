import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { buildEscalationFixture } from "../src/modules/office-operations/fixtures/escalationFixture.js";
import { createLocalClient, runEscalationRehearsal } from "../src/modules/office-operations/escalationRehearsal.js";

const cli = fileURLToPath(new URL("../src/modules/office-operations/escalationRehearsal.cli.js", import.meta.url));
const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], {
  encoding: "utf8", env: { PATH: process.env.PATH, ...env }
});

test("Sales -> department approver -> Management -> Fleet rehearsal passes with every refusal", async () => {
  const fixture = buildEscalationFixture();
  const client = createLocalClient(fixture);
  try {
    const { passed, steps } = await runEscalationRehearsal(client, fixture);
    assert.deepEqual(steps.filter(step => !step.ok), []);
    assert.equal(passed, true);
    assert.ok(steps.length >= 20);
  } finally {
    client.restore();
  }
});

test("the rehearsal fails if Fleet is alerted before the final approval", async () => {
  const fixture = buildEscalationFixture();
  const client = createLocalClient(fixture);
  const realCall = client.call.bind(client);
  // Simulate a regression: a booking notice reaches Fleet as soon as the department approves.
  client.call = async (who, action, options) => {
    const result = await realCall(who, action, options);
    if (who === "approver" && action === "approve") {
      client.db.notifications.push({ id: "leak", type: "transport_booking_needed", user_id: "fx-fleet", read_by: [], created_at: new Date().toISOString() });
    }
    return result;
  };
  try {
    const { passed, steps } = await runEscalationRehearsal(client, fixture);
    assert.equal(passed, false);
    assert.ok(steps.some(step => !step.ok && /Fleet still sees nothing/.test(step.name)));
  } finally {
    client.restore();
  }
});

test("the CLI previews by default and refuses ungated hosted runs", () => {
  const preview = run([]);
  assert.equal(preview.status, 0);
  assert.match(preview.stdout, /Nothing was run/);
  assert.equal(run(["--remote"]).status, 0); // no --execute: still a preview
  assert.match(run(["--remote"]).stdout, /Nothing was run/);

  const noConfig = run(["--remote", "--execute"]);
  assert.equal(noConfig.status, 1);
  assert.match(noConfig.stderr, /ORAC_REHEARSAL_CONFIG/);
});

test("the CLI hosted gate checks allow-list, production-looking hosts and the confirmation word", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-"));
  const write = baseUrl => {
    const file = join(dir, "c.json");
    writeFileSync(file, JSON.stringify({
      baseUrl, officeId: "o", chargeOfficeId: "o",
      tokens: Object.fromEntries(["sales", "approver", "manager", "fleet", "bystander"].map(k => [k, "fictional"])),
      routes: { create: "/x", list: "/x", approve: "/x/:id", alerts: "/n" }
    }));
    return file;
  };
  const gate = (baseUrl, env) => run(["--remote", "--execute"], { ORAC_REHEARSAL_CONFIG: write(baseUrl), ...env });
  assert.match(gate("https://staging.example.test", {}).stderr, /ALLOWED_HOSTS/);
  assert.match(gate("https://prod.example.test", { ORAC_REHEARSAL_ALLOWED_HOSTS: "prod.example.test" }).stderr, /production/);
  assert.match(gate("https://staging.example.test", { ORAC_REHEARSAL_ALLOWED_HOSTS: "staging.example.test" }).stderr, /CONFIRM/);
  assert.match(gate("http://staging.example.test", { ORAC_REHEARSAL_ALLOWED_HOSTS: "staging.example.test" }).stderr, /https/);
});
