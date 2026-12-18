// Rollback commands as reviewable text. Nothing here is executed by this repository's tooling.
// Every value interpolated into a command is validated first, so evidence cannot inject shell text.

export const APP_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const FLY_IMAGE = (app) => new RegExp(`^registry\\.fly\\.io/${app.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?::[A-Za-z0-9][A-Za-z0-9._-]{0,127}|@sha256:[0-9a-f]{64})$`);
const SHA40 = /^[0-9a-f]{40}$/;
const DEPLOY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{3,63}$/;

export function validateBackendImageRef(ref, app) {
  return typeof ref === "string" && APP_NAME.test(app || "") && FLY_IMAGE(app).test(ref);
}

export function validateFrontendRef(kind, ref) {
  if (kind === "commit") return typeof ref === "string" && SHA40.test(ref);
  if (kind === "deploy_id") return typeof ref === "string" && DEPLOY_ID.test(ref);
  return false;
}

const MISSING = (what) => `<MISSING: ${what}>`;

export function buildRollbackPlan({ target, config, backendImage, frontendRef, frontendKind }) {
  const env = config?.[target];
  if (!env || !APP_NAME.test(env.app || "")) throw new Error(`No deploy file names an app for ${target}.`);
  const app = env.app;
  const flyFile = target === "production" ? "fly.toml" : "fly.staging.toml";
  const problems = [];
  let image = backendImage;
  if (!validateBackendImageRef(image, app)) {
    problems.push(image ? `Backend rollback image is not a registry.fly.io/${app} reference and was not printed.` : "No backend rollback image is recorded.");
    image = MISSING(`record registry.fly.io/${app}:<tag> from \`flyctl releases -a ${app}\` BEFORE deploying`);
  }
  let frontend = frontendRef;
  if (!validateFrontendRef(frontendKind, frontend)) {
    problems.push(frontendRef ? "Frontend rollback reference is malformed and was not printed." : "No frontend rollback reference is recorded.");
    frontend = MISSING("previous portal commit SHA or deploy id from the frontend host");
  }
  const steps = [
    {
      id: "capture",
      title: "1. Capture current state (read-only)",
      mutating: false,
      commands: [
        `flyctl status -a ${app} --json`,
        `flyctl releases -a ${app}`,
        `flyctl image show -a ${app}`,
        `curl -fsS https://${env.host}${env.health_path || "/healthz"}`
      ],
      notes: ["Save the output (it contains no secret values) next to the incident or release record before changing anything."]
    },
    {
      id: "backend",
      title: "2. Backend: redeploy the recorded image",
      mutating: true,
      commands: [`cd orac-backend && flyctl deploy -c ${flyFile} -a ${app} --image ${image}`],
      notes: [
        "Both -c and -a are explicit: a bare `flyctl deploy` in orac-backend/ would use fly.toml, which names the production app.",
        "Requires sign-off by the release owner. This is a deploy; it does not touch the database."
      ]
    },
    {
      id: "verify-backend",
      title: "3. Verify the backend rolled back",
      mutating: false,
      commands: [
        `flyctl status -a ${app} --json`,
        `curl -fsS https://${env.host}${env.health_path || "/healthz"}`
      ],
      notes: ["Expect HTTP 200 with success=true, status=ok and store_driver=postgres, and the image reported by Fly to equal the rollback image."]
    },
    {
      id: "frontend",
      title: "4. Frontend: redeploy the recorded portal build",
      mutating: true,
      commands: [`# In the frontend host's dashboard, redeploy: ${frontend}`, `git cat-file -t ${SHA40.test(frontend) ? frontend : "<commit>"}   # local check that the commit exists`],
      notes: [
        "Host-specific and not automated here. The committed render.yaml points the portal at the PRODUCTION API, so a staging bundle needs its own build setting.",
        "After redeploying, re-run the checker with --probe and --frontend-url to confirm the bundle's API target."
      ]
    },
    {
      id: "database",
      title: "5. Database: DECISION GATE, not a routine rollback step",
      mutating: true,
      commands: [
        "# Do not restore over the live database. Restore the approved provider snapshot into a NEW, separate database or branch first.",
        "# Then compare row counts on the restored copy (read-only):",
        "PGOPTIONS='-c default_transaction_read_only=on' psql \"$RESTORED_DATABASE_URL\" -c \"SELECT count(*) AS store_rows FROM store;\" -c \"SELECT count(*) AS stored_file_rows, coalesce(sum(length(content)),0) AS stored_file_bytes FROM stored_files;\"",
        `# Only after a named company decision: point the API at the restored database without placing the value in shell history or this output.`,
        `printf 'DATABASE_URL=%s\\n' "$RESTORED_DATABASE_URL" | flyctl secrets import -a ${app}`
      ],
      notes: [
        "Anything written after the snapshot is lost on a restore. Record who accepts that and why.",
        "Changing a Fly secret restarts the app. Confirm flag spelling with `flyctl secrets import --help` before use (not run here).",
        "The restored copy must contain both backup tables: store and stored_files."
      ]
    },
    {
      id: "record",
      title: "6. Record the outcome",
      mutating: false,
      commands: [
        `node scripts/verify-pilot-release.mjs --target ${target} --candidate-sha <rolled-back-sha> --evidence <new-evidence.json> --probe --frontend-url <portal-url>`
      ],
      notes: ["Run from orac-backend/. The rolled-back build is now the candidate and needs fresh evidence."]
    }
  ];
  return { target, app, problems, steps };
}

export function renderRollbackPlan(plan) {
  const lines = [
    `ROLLBACK PLAN (${plan.target}, app ${plan.app})`,
    "PRINT ONLY: nothing below has been executed. Review each step; steps marked MUTATING need sign-off.",
    ""
  ];
  if (plan.problems.length) {
    lines.push("Cannot be run as printed:");
    for (const problem of plan.problems) lines.push(`  - ${problem}`);
    lines.push("");
  }
  for (const step of plan.steps) {
    lines.push(`${step.title}${step.mutating ? "   [MUTATING]" : ""}`);
    for (const command of step.commands) lines.push(`    ${command}`);
    for (const note of step.notes) lines.push(`    note: ${note}`);
    lines.push("");
  }
  return lines.join("\n");
}
