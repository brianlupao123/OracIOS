// Fictional fixtures for the ORAC Guide role matrix (lane 03).
// Fictional accounts only (.invalid addresses). Nothing here touches a store,
// a mailbox or a hosted service.
//
// Read-only matrix report, from orac-backend/:
//   node src/services/guideFixtures.js          (table)
//   node src/services/guideFixtures.js --json   (machine-readable)

import { fileURLToPath } from "node:url";
import { buildWorkflowReply } from "./aiWorkflowAssistant.js";
import { withGuideFeatures, GUIDE_FEATURES } from "./guideDestinations.js";

const slug = (role) => role.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");

export function fixtureActor(role) {
  return {
    id: `guide-fixture-${slug(role)}`,
    name: `Guide Fixture ${role}`,
    email: `guide.${slug(role)}@orac-guide-fixture.invalid`,
    role,
    is_active: true,
    ...(role === "Client Viewer" ? { client_id: "guide-fixture-client-a" } : {})
  };
}

// allowed: [question, expected article id]; refused: a question the role must be declined.
// `proved` rows are answers already proved on staging and must not change.
export const GUIDE_MATRIX = Object.freeze([
  { role: "Admin", allowed: ["How do I approve an access request?", "access-and-accounts"], refused: "How do I submit a timesheet for kiosk entry of walk-in cash sales?", proved: true },
  { role: "Management", allowed: ["How do I approve a quotation?", "quote-lifecycle"], refused: "How do I acknowledge a service request?", proved: true },
  { role: "Sales", allowed: ["How do I send a quote?", "quote-lifecycle"], refused: "How do I approve a timesheet?", proved: true },
  { role: "Finance", allowed: ["What do I need before I can raise an invoice?", "invoicing"], refused: "How do I approve a timesheet?", proved: true },
  { role: "Operations", allowed: ["Who reviews a timesheet and what does Client_Acknowledged mean?", "timesheet-lifecycle"], refused: "How do I raise an invoice?", proved: true },
  { role: "Supervisor", allowed: ["How do I review a timesheet?", "timesheet-lifecycle"], refused: "How do I raise an invoice?", proved: true, extra: [["Which job am I on?", "my-assigned-job"]] },
  { role: "Technician", allowed: ["How do I resubmit a returned timesheet?", "timesheet-lifecycle"], refused: "How do I verify a purchase order?", proved: true, extra: [["Where do I find my payslip?", "my-payslips"], ["Where do I find the job I am assigned to?", "my-assigned-job"], ["How do I clock in?", "attendance-clock"]] },
  { role: "Client Viewer", allowed: ["How do I submit my purchase order?", "po-and-amendments"], refused: "How do I record a stock movement?", proved: true, extra: [["How do I confirm the work was done?", "client-confirm-work"]] },
  { role: "Human Resources", allowed: ["Is this worker ready to be assigned?", "hr-worker-readiness"], refused: "How do I verify a purchase order?", extra: [["How do I record a qualification?", "hr-record-qualification"], ["Where do I record a mine site induction?", "hr-mine-induction"]], feature: "artisanVault", featurePath: "/artisans" },
  { role: "Procurement & Stores", allowed: ["The goods arrived. How do I record them?", "ps-procurement-lifecycle"], refused: "How do I approve a timesheet?", extra: [["I need to take stock for a job.", "ps-store-issue"], ["I need to buy something for a job.", "ps-procurement-lifecycle"]], feature: "procurement", featurePath: "/procurement" },
  { role: "Fleet & Facilities", allowed: ["Is this vehicle already on the register?", "ff-vehicle-register"], refused: "How do I raise an invoice?", extra: [["How do I add a new vehicle?", "ff-vehicle-register"], ["How do I log fuel for a trip?", "ff-trips-and-fuel"], ["A vehicle is going out to a job. What do I do?", "ff-trips-and-fuel"]], feature: "fleetHse", featurePath: "/fleet" },
  { role: "HSE & Quality", allowed: ["How do I follow up a corrective action?", "hq-corrective-actions"], refused: "How do I send a quote?", extra: [["How do I record a PPE check before dispatch?", "hq-tasks-not-covered"], ["Someone had a near miss. How do I report it?", "hq-tasks-not-covered"]], feature: "fleetHse", featurePath: "/hse" }
]);

export const FEATURE_STATES = Object.freeze({
  allOff: Object.fromEntries(GUIDE_FEATURES.map((key) => [key, false])),
  allOn: Object.fromEntries(GUIDE_FEATURES.map((key) => [key, true]))
});

const claimFactory = (_payload, metric, text) => ({ metric, text });

export function askGuide(role, question, features = FEATURE_STATES.allOff) {
  return withGuideFeatures(features, () => buildWorkflowReply({ actor: fixtureActor(role), question, payload: {}, claimFactory, now: new Date("2026-12-18T00:00:00Z") }));
}

export function matrixRows() {
  const rows = [];
  for (const [state, features] of Object.entries(FEATURE_STATES)) {
    for (const entry of GUIDE_MATRIX) {
      const questions = [["allowed", ...entry.allowed], ...(entry.extra || []).map((item) => ["allowed", ...item]), ["refused", entry.refused, null]];
      for (const [kind, question, expected] of questions) {
        const reply = askGuide(entry.role, question, features);
        rows.push({ features: state, role: entry.role, kind, question, expectedArticle: expected, outcome: reply?.outcome ?? "not_a_workflow_question", article: reply?.articleIds?.[0] ?? null, links: (reply?.links || []).map((link) => link.path) });
      }
    }
  }
  return rows;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rows = matrixRows();
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows, null, 2));
  else for (const row of rows) console.log(`${row.features.padEnd(6)} ${row.role.padEnd(21)} ${row.kind.padEnd(7)} ${row.outcome.padEnd(9)} ${String(row.article).padEnd(26)} [${row.links.join(", ")}]  ${row.question}`);
}
