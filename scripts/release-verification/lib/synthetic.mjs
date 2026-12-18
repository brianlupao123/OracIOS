// Synthetic, fictional release evidence. Every value is made up; the SHAs and fingerprints are not real.
// "production.pass" is a tooling fixture: it does NOT describe the real production state.
import { SYNTHETIC } from "../../staging-acceptance/lib/synthetic.mjs";

const C = SYNTHETIC.candidate;
const DB = {
  staging: { host_fingerprint: "sha256:1111111111111111", database_fingerprint: "sha256:aaaaaaaaaaaaaaaa" },
  production: { host_fingerprint: "sha256:2222222222222222", database_fingerprint: "sha256:bbbbbbbbbbbbbbbb" }
};

function base(target) {
  const app = target === "production" ? "orac-operations-api" : "orac-operations-api-staging";
  const host = `${app}.fly.dev`;
  const image = `registry.fly.io/${app}:deployment-01FICTIONAL000000000075`;
  return {
    schema: "orac-release-evidence/1",
    synthetic: true,
    _note: "FICTIONAL FIXTURE. Not evidence about any real release.",
    target,
    captured_at: "2026-12-18T09:30:00Z",
    candidate: { sha: C, branch: "review/fictional-candidate" },
    ci: {
      backend: { sha: C, conclusion: "success", run_ref: "FICTIONAL-CI-BACKEND-1" },
      frontend: { sha: C, conclusion: "success", run_ref: "FICTIONAL-CI-FRONTEND-1" }
    },
    api: {
      app, version: 75, commit: C, image, expected_image: image,
      health: { status_code: 200, observed_at: "2026-12-18T09:20:00Z", body: { success: true, status: "ok", store_driver: "postgres" } },
      machines: { total: 1, started: 1, checks_passing: 1, checks_total: 1 }
    },
    frontend: { release_id: "fictional-portal-build-31", commit: C, api_base_url: `https://${host}/api`, api_hosts_in_bundle: [host] },
    databases: structuredClone(DB)
  };
}

function productionExtras(evidence) {
  evidence.backup = {
    provider: "Fictional provider", snapshot_ref: "FICTIONAL-SNAPSHOT-0001", environment: "production",
    database_fingerprint: DB.production.database_fingerprint, tables_covered: ["store", "stored_files"],
    taken_at: "2026-12-18T07:00:00Z",
    approval: { approved_by: "Fictional Approver", approved_at: "2026-12-18T07:30:00Z", ref: "FICTIONAL-APPROVAL-1" },
    restore_test: {
      performed: true, restored_at: "2026-12-18T08:00:00Z", target_fingerprint: "sha256:cccccccccccccccc",
      verified_by: "Fictional Operator", evidence_ref: "FICTIONAL-RESTORE-NOTE-1",
      row_counts: { store: { source: 1, restored: 1 }, stored_files: { source: 12, restored: 12 } }
    }
  };
  evidence.rollback = {
    backend_image: { ref: "registry.fly.io/orac-operations-api:deployment-01FICTIONAL000000000074", recorded_at: "2026-12-18T06:00:00Z", source: "flyctl releases" },
    frontend: { kind: "commit", ref: SYNTHETIC.previousProduction, recorded_at: "2026-12-18T06:05:00Z" }
  };
  evidence.admin_onboarding = {
    requested_role: "Admin",
    preflight: { inspect_ref: "FICTIONAL-INSPECT-OUTPUT-1", active_admin_count_before: 1 },
    setup_flow: { status: "completed", performed_by: "Fictional Existing Admin", completed_at: "2026-12-18T09:00:00Z", evidence_ref: "FICTIONAL-SETUP-NOTE-1", password_set_by: "account_owner" },
    post_setup: { observed_role: "Admin", observed_active: true, active_admin_count_after: 2 }
  };
  return evidence;
}

export function buildReleaseEvidence(variant) {
  switch (variant) {
    case "staging.pass":
      return base("staging");
    case "production.pass":
      return productionExtras(base("production"));
    case "production.blocked": {
      // Mirrors the situation reported in HANDOFF.md: rollback recorded, but no snapshot/restore proof and no invitation yet.
      const evidence = productionExtras(base("production"));
      delete evidence.backup;
      evidence.admin_onboarding.setup_flow = { status: "not_started" };
      delete evidence.admin_onboarding.post_setup;
      return evidence;
    }
    case "production.fail": {
      const evidence = productionExtras(base("production"));
      evidence.frontend.commit = SYNTHETIC.previousProduction;
      evidence.frontend.api_base_url = "https://orac-operations-api-staging.fly.dev/api";
      evidence.frontend.api_hosts_in_bundle = ["orac-operations-api-staging.fly.dev"];
      evidence.api.image = "registry.fly.io/orac-operations-api-staging:deployment-01FICTIONAL000000000075";
      evidence.api.health.status_code = 503;
      evidence.databases.staging = structuredClone(DB.production);
      evidence.backup.taken_at = "2026-12-15T07:00:00Z";
      evidence.backup.tables_covered = ["store"];
      evidence.rollback.backend_image.ref = evidence.api.expected_image;
      evidence.admin_onboarding.requested_role = "Super Admin";
      return evidence;
    }
    default:
      throw new Error(`Unknown fixture variant ${variant}`);
  }
}

export const RELEASE_FIXTURES = Object.freeze({
  "staging.pass.synthetic.json": "staging.pass",
  "production.pass.synthetic.json": "production.pass",
  "production.blocked.synthetic.json": "production.blocked",
  "production.fail.synthetic.json": "production.fail"
});
