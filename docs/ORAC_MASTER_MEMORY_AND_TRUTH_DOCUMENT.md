# ORAC system: what is true today

**Checked on 27 December 2026** against staging commit `979093e` and production release `aed716e`.

This page replaces the November 2026 version, which described plans that have since been built or dropped. The old text is in Git history. If this page and the code disagree, the code is right: fix this page.

## 1. What ORAC is

ORAC is the operations portal of Orac Systems (Handon Enterprises Pvt Ltd). It keeps one linked record of a job, from the client's request to the invoice follow-up:

**Enquiry → Quotation → Client order (PO) → Job card → Signed hours → Invoice pack → Payment follow-up**

It also covers stores, vehicles, safety, staff records, internal requests, meetings and office reports.

**What it is not**

- It is not the accounting system. **Sage Pastel stays the official system for invoices and accounts.** ORAC records the Pastel invoice number and totals, prepares the evidence, and exports files for review in Pastel. It does not post into Pastel.
- It does not replace signed paper. **The client supervisor's signature on the paper timesheet is the client's approval of the hours.** Staff type those hours into ORAC once.
- It does not move money.

## 2. Status in plain words

| Statement | True today? | Evidence |
|---|---|---|
| The production portal and API are live | Yes | Checked 27 Dec: the API answers on PostgreSQL, and the portal serves the 22 December release |
| The automated tests pass | Yes, on staging `979093e` | GitHub CI, 27 Dec. Backend: 3,335 tests, 3,308 pass, 0 fail, 27 skipped. Portal: 1,031 pass, 0 fail |
| A full job has been walked through with practice data | Yes, on staging | 22 Dec rehearsal with fictional records, from quotation to part payment |
| Each office has accepted its daily work | **No** | Acceptance register: 113 tasks across 12 roles, all still pending |
| An invoice batch has been reconciled with Pastel | **No** | Finance still has to reconcile a practice batch |
| ORAC emails real clients | **Not proven** | Email is switched on per environment. Delivery to a real client has not been accepted |
| The new public website sends enquiries to ORAC | **Not confirmed** | Its API address needs checking in the hosting settings (section 7) |

"Tests pass" means the software does what its tests describe. It does not mean the offices have accepted it.

## 3. Where everything runs

| Part | Host | Address | Built from |
|---|---|---|---|
| Production portal | Render | https://orac-industrial-service-portal.onrender.com | branch `release/production-20261219` |
| Production API | Fly.io (Johannesburg) | https://orac-operations-api.fly.dev | deployed by hand from the release commit |
| Production database | Neon PostgreSQL | private | |
| Staging portal | Render | https://orac-portal-staging.onrender.com | branch `staging` |
| Staging API | Fly.io | `orac-operations-api-staging` | deployed by hand |
| New public website | Vercel | https://orac-system-web.vercel.app | repository `Orac-system-web`, branch `main` |
| Current company website | WordPress | https://oracsystems.co.zw | separate, not in any repository |

- Staging uses its own database, with practice data only.
- Both Render portals rebuild by themselves when their branch changes. **A push to the release branch changes production.**
- The branch `master` is old. Do not release from it.
- Production API machines stop when idle, so the first request after a quiet period is slower.

## 4. How it is built

| | Backend (`orac-backend`) | Portal (`orac-ios-frontend`) |
|---|---|---|
| Built with | Node.js, Express 5, Zod | React 18, Vite 5, Tailwind 3 |
| Size | 315 source files, 319 test files | 300 source files, 150 test files |
| Main folders | 26 areas in `src/modules` | 19 areas in `src/features` |
| Libraries | bcrypt, express, jsonwebtoken, pg, qrcode, sharp, zod | react, react-dom, react-router-dom, jsqr |

- **Data.** Business records are kept as one JSON document in the PostgreSQL table `store`. Uploaded files are in `stored_files`. A backup must include both. `rate_limit_counters` holds request limits.
- **Development** can use a JSON file instead of PostgreSQL (`STORE_DRIVER=json`).
- **PDFs** come from ORAC's own code in `orac-backend/src/pdfGenerator.js`.
- **Money** is recorded in USD.

## 5. Who can do what

There are 12 sign-in roles: Admin, Management, Sales, Operations, Technician, Supervisor, Finance, Client Viewer, Procurement & Stores, Fleet & Facilities, HSE & Quality, and Human Resources.

The rules are in `orac-backend/src/permissions.js`. The server applies them to requests, so hiding a button is never the only protection.

| Step | Who |
|---|---|
| Create and send a quotation | Sales, Admin |
| Record the client's order | Sales, Finance, Admin |
| Verify the client's order | Finance or Admin, but not the person who recorded it |
| Send a crew | Operations, Admin |
| Type in daily hours | Sales, Operations, Supervisor, Technician, Admin |
| Review daily hours | Supervisor, Operations, Admin |

## 6. Rules the software enforces

1. An invoice email needs the recorded Pastel invoice and the signed timesheets attached.
2. A job card that is already invoiced cannot be invoiced again.
3. A sent quotation is changed through a revision. The original is kept.
4. If ORAC cannot tell whether an email arrived, it blocks another send until someone checks.
5. A public web form sent twice by accident is saved once.
6. Quotation and invoice emails refuse stand-in addresses such as `example.com`.

## 7. Settings that change what people see

These are set per environment, not in code. Management should confirm the production choices.

| Area | Setting |
|---|---|
| Quotation, invoice, payslip, password and account emails | `ORAC_QUOTATION_EMAIL_ENABLED`, `ORAC_INVOICE_EMAIL_ENABLED`, `ORAC_PAYSLIP_EMAIL_ENABLED`, `ORAC_PASSWORD_RESET_EMAIL_ENABLED`, `ORAC_SETUP_EMAIL_ENABLED`, `COMMUNICATIONS_DRY_RUN` |
| Who may receive email while testing | `CONTROLLED_RECIPIENT_ALLOWLIST` |
| Optional portal sections: stores, fleet and safety, staff documents, surveys, feedback, sensors | `VITE_ORAC_*_SUBSYSTEM`, read when the portal is built |
| Tax approval before documents go out | `ORAC_REQUIRE_APPROVED_TAX` |
| Transport request offices and approvers | `ORAC_TRANSPORT_OFFICES` |
| Staff ID attendance | `ORAC_ATTENDANCE_ENABLED` |

The public website's own setting `VITE_ORAC_IOS_API_URL` must end in `/api/leads`. Without that ending, its survey and feedback forms cannot reach ORAC.

## 8. Built, but not in use

- **Scanning QR codes at mine sites:** built, then dropped after management feedback on 14 December 2026. Paper timesheets stay. Staff ID attendance is meant for the office reception.
- **Sensor readings:** screens exist, but no real sensors are connected.
- **Video surveys:** need a paid video service key.

## 9. Waiting to be released

| Change | Where |
|---|---|
| Choose each client's salesperson, by hand or in the client import | on `staging` |
| Clearer role menu, and clearer HR, staff document and fleet forms | pull request 1 |
| Document layout, Harare time, ORAC tax number and payment instructions, quote numbering | pull request 2 |
| Plain-words messages, and pages that open at the top with their own title | pull request 8 |
| Example addresses in the tests | pull request 4 |

Production still runs the 22 December release, so none of these are live.

## 10. What is left before real clients pay

| # | What | Who |
|---|---|---|
| 1 | Review and merge the open pull requests, then release them | Project lead |
| 2 | Enter ORAC's tax number and payment instructions in Admin → Company profile | Finance, Admin |
| 3 | Confirm how tax applies to quotations, and set it | Finance |
| 4 | Confirm the company address, phone and email | Admin |
| 5 | Reconcile one practice batch in Pastel | Finance |
| 6 | Decide who checks that typed hours match the signed paper | Management |
| 7 | Name the person for each office, and the approval limits | Management |
| 8 | Work through the 113 acceptance tasks and sign them off | Office leads |
| 9 | Decide what a payslip shows, and approve payslip delivery | Finance |

## 11. How to release to production

1. Get a dated approval that names the exact commit.
2. Take a new database backup, restore it to a separate branch, and compare. The release procedure does not accept a backup older than 24 hours.
3. Write down the current portal deploy and API image, so they can be put back.
4. Check that both CI runs passed on that commit.
5. Release the portal and the API, and check each one separately.
6. Run the release checker: `orac-backend/scripts/verify-pilot-release.mjs`.
7. Record the result with the date.

## 12. Working rules

- Test on staging with fictional records. Never copy client or staff records into tests, screenshots or this public repository.
- Never put passwords, keys or database addresses in code, documents or chat.
- All tests must pass before a merge.
- Do not write "done", "accepted" or "live" without the evidence for it.

## 13. How to check these facts yourself

```bash
git fetch origin
git log --oneline -5 origin/staging                       # newest staging code
git log --oneline -1 origin/release/production-20261219   # production release
curl https://orac-operations-api.fly.dev/healthz          # is the API up?
cd orac-backend && npm test                               # backend tests
cd ../orac-ios-frontend && npm test && npm run build      # portal tests and build
```

## 14. Older documents

Files in `docs/` and `orac-backend/` dated October or November 2026 are kept as history. They describe plans and earlier states. Check them against this page before relying on them.
