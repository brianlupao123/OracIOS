#!/usr/bin/env node
// Escalation rehearsal. Default is PREVIEW: prints the plan and touches nothing.
//   --local                      run in-process against fictional data (no network, no store)
//   --remote --execute           hosted fictional office; see the gates below
import { readFileSync } from "node:fs";
import { buildEscalationFixture } from "./fixtures/escalationFixture.js";
import { createLocalClient, runEscalationRehearsal } from "./escalationRehearsal.js";

const args = new Set(process.argv.slice(2));
const fixture = buildEscalationFixture();
const PRODUCTION_HOST = /(^|[.-])(prod|production|live)([.-]|$)/i;
const REQUIRED_ROUTES = ["create", "list", "approve", "alerts"];

function plan() {
  console.log("Escalation rehearsal (preview). Nothing was run.");
  console.log("Flow: Sales -> designated department approver -> independent Management -> Fleet.");
  console.log("Asserts: Fleet sees no transport alert or request before the final approval; refusals for requester, bystander, Fleet, skipped step and repeats.");
  console.log("Fictional accounts:", fixture.users.map(user => `${user.id} (${user.role})`).join(", "));
  console.log("Required host policy shape (ORAC_TRANSPORT_OFFICES):", JSON.stringify(fixture.transportPolicy));
  console.log("Run in-process: node src/modules/office-operations/escalationRehearsal.cli.js --local");
  console.log("Hosted: --remote --execute with ORAC_REHEARSAL_CONFIG=<json file>, ORAC_REHEARSAL_ALLOWED_HOSTS=<host>, ORAC_REHEARSAL_CONFIRM=FICTIONAL-ONLY");
}

function remoteClient() {
  const configPath = process.env.ORAC_REHEARSAL_CONFIG;
  if (!configPath) throw new Error("Set ORAC_REHEARSAL_CONFIG to a JSON file with baseUrl, tokens, routes, officeId and chargeOfficeId.");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const url = new URL(config.baseUrl);
  const allowed = (process.env.ORAC_REHEARSAL_ALLOWED_HOSTS || "").split(",").map(host => host.trim()).filter(Boolean);
  if (url.protocol !== "https:" && url.hostname !== "localhost") throw new Error("Use https (or localhost).");
  if (!allowed.includes(url.hostname)) throw new Error(`Host ${url.hostname} is not in ORAC_REHEARSAL_ALLOWED_HOSTS.`);
  if (PRODUCTION_HOST.test(url.hostname)) throw new Error("Refusing a host that looks like production.");
  if (process.env.ORAC_REHEARSAL_CONFIRM !== "FICTIONAL-ONLY") throw new Error("Set ORAC_REHEARSAL_CONFIRM=FICTIONAL-ONLY.");
  for (const who of ["sales", "approver", "manager", "fleet", "bystander"]) {
    if (!config.tokens?.[who]) throw new Error(`Missing token for fictional account ${who}.`);
  }
  for (const key of REQUIRED_ROUTES) if (!config.routes?.[key]) throw new Error(`Missing route ${key}. Routes are not guessed.`);
  const send = async (who, method, route, body) => {
    const response = await fetch(new URL(route, url), {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${config.tokens[who]}` },
      body: body ? JSON.stringify(body) : undefined
    });
    return { code: response.status, ...(await response.json().catch(() => ({}))) };
  };
  return {
    async call(who, action, { id, body } = {}) {
      if (action === "create") return send(who, "POST", config.routes.create, { ...body, officeId: config.officeId, chargeOfficeId: config.chargeOfficeId });
      if (action === "list") return send(who, "GET", config.routes.list);
      return send(who, "POST", config.routes.approve.replace(":id", encodeURIComponent(id)));
    },
    async alerts(who) { return (await send(who, "GET", config.routes.alerts)).data || []; }
  };
}

async function main() {
  if (!args.has("--local") && !args.has("--remote")) return plan();
  let client;
  if (args.has("--local")) client = createLocalClient(fixture);
  else {
    if (!args.has("--execute")) return plan();
    client = remoteClient();
  }
  try {
    const { passed, steps } = await runEscalationRehearsal(client, fixture);
    for (const step of steps) console.log(`${step.ok ? "PASS" : "FAIL"}  ${step.name}${step.detail ? " — " + step.detail : ""}`);
    process.exitCode = passed ? 0 : 1;
  } finally {
    client.restore?.();
  }
}

main().catch(error => { console.error("Stopped:", error.message); process.exitCode = 1; });
