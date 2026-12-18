# ORAC Guide browser test proposal (lane 03). Proposal only: nothing here has been run.

Scope: the ORAC Guide panel for all 12 roles, on a **local or isolated staging build**, against a **json store with
COMMUNICATIONS_DRY_RUN=true**. No hosted writes, no real email, no production data, no flag changes on shared hosts.

## Fictional accounts (create only in the isolated store; never reuse real addresses)

| Role | Login (fictional) |
| --- | --- |
| Admin | guide.admin@orac-guide-fixture.invalid |
| Management | guide.management@orac-guide-fixture.invalid |
| Sales | guide.sales@orac-guide-fixture.invalid |
| Operations | guide.operations@orac-guide-fixture.invalid |
| Technician | guide.technician@orac-guide-fixture.invalid |
| Supervisor | guide.supervisor@orac-guide-fixture.invalid |
| Finance | guide.finance@orac-guide-fixture.invalid |
| Client Viewer (client "Guide Fixture Client A") | guide.client-viewer@orac-guide-fixture.invalid |
| Human Resources | guide.human-resources@orac-guide-fixture.invalid |
| Procurement & Stores | guide.procurement-stores@orac-guide-fixture.invalid |
| Fleet & Facilities | guide.fleet-facilities@orac-guide-fixture.invalid |
| HSE & Quality | guide.hse-quality@orac-guide-fixture.invalid |

## Runs

Run the same script twice per build: **A** all three features off (procurement, fleet/HSE, artisan vault), **B** all on.
Also run C: only one feature on at a time, for the four specialist roles.

For each role, in a fresh session:
1. Open the Guide. Confirm the "not generative AI" line and the "Workflow guides for <role>" list.
2. Ask the allowed question from `src/services/guideFixtures.js` (GUIDE_MATRIX). Expect label "Workflow guidance".
3. Ask the refused question. Expect label "Declined" and, at most, an Open Dashboard button.
4. For every "Open <screen>" button: it must exist only in the expected run (specialist screens in B only), clicking it must
   land on that route without a redirect or access error, and no other button may appear.
5. Run A for the four specialist roles: the answer must say "Screen availability: ORAC could not confirm..." and show no Open button.
6. Confirm the answers for Sales, Management and Finance in the Guide match the pre-patch wording (preserved proved answers).
7. Confirm no network request other than the Guide's own /ai/ calls, and no record changed (audit log shows no new write).

Expected buttons (B): HR Artisan Vault; Procurement & Stores Procurement; Fleet & Facilities Fleet Logistics;
HSE & Quality HSE Compliance. Never expected in any run: /attendance, /imports, /internal-meetings.

## Automation notes
Playwright, one spec per run state, storage state per account. Pass the matrix as JSON from
`node src/services/guideFixtures.js --json` so browser and unit expectations cannot drift.
