# PR #1128 — local-only QA (Windows PowerShell, no Render cost)

Use a **separate browser profile**, a **fresh local filesystem folder** and only
the candidate branch. This is a localhost check, not physical-phone QA and not a
test of Stripe subscription/webhook integration.

## Prerequisites

- Node.js 20 and Git installed on the Windows PC.
- Do not start the production Render service or import actual farmer backups.
- Do **not** enter live Stripe, Resend, LINE, push notification or other secrets.
- Use test-only credentials. Never use an existing FarmPro account/farm.
- Vite runs on port 5173 and only proxies /api to the local server on 4000.

## Separate local worktree (PowerShell)

From an existing checked-out FarmPro repository:

```powershell
git fetch origin
git worktree add ..\FarmPro-pr1128-qa origin/feat/free-cattle-limit-standard-inline-20261215
cd ..\FarmPro-pr1128-qa
npm --prefix client ci
npm --prefix server ci
```

Record `git rev-parse HEAD`. In **PowerShell terminal A**:

```powershell
$env:FARMPRO_QA_PREVIEW = "true"
$env:FARMPRO_DATA_DIR = Join-Path (Get-Location) ".qa-data-pr1128"
$env:FARMPRO_AUTH_SECRET = "LOCAL-QA-NONPRODUCTION-REPLACE-WITH-UNIQUE-RANDOM-STRING"
$env:PORT = "4000"
$env:NODE_ENV = "development"
npm --prefix server run user:create -- --farm-id qa_pr1128_test --farm-name "PR1128架空農場" --name "QA担当" --email "pr1128@example.invalid" --password "REPLACE-WITH-UNIQUE-QA-PASSWORD"
npm --prefix server run dev
```

The server must say it is listening on localhost. **Never** configure a production
data folder or a secret from Render.

In **PowerShell terminal B** (same QA worktree):

```powershell
$env:VITE_FARMPRO_QA_PREVIEW = "true"
npm --prefix client run dev
```

Open `http://localhost:5173/login?devPlan=free` in a new private browser
profile. Sign in with the **test-only** email and password created above. Both
server and client are local and the API proxy is `127.0.0.1:4000`.

## Validation

1. Through the cattle creation form, register **nine synthetic breeding females**,
   each with distinct ear tags. Check the Standard notice is absent.
2. Register the tenth female. Check the exact inline copy appears once above
   the list. Open `Standardを見る` and check the URL points to
   `/paid-plan?plan=standard`.
3. The QA-only plan page must show the payment-disabled notice; neither live
   Stripe card payment nor bank application controls may be present.
4. Record one artificial breeding-history event on a test cow, and take a JSON
   backup. Check Free rejects the 11th breeding-female registration.
5. **Using the same test browser profile**, open
   `http://localhost:5173/cattle?devPlan=standard`. The query parameter is
   the existing DEV plan selector, not a subscription change.
6. Reopen the cattle list. Verify all ten ear tags and breeding history remain;
   the inline Free notice is absent.
7. Register an 11th synthetic breeding female through the app form and confirm
   11 distinct ear tags. Record any sync warning. The local QA server is still
   serving a Free-plan authentication identity, so cloud synchronization may
   remain blocked or pending. **Do not count it as end-to-end paid sync success.**
8. To test mixed stages, start with a fresh QA data profile and repeat with
   nine breeding females plus one growing heifer; the notice must stay hidden
   until the tenth breeding female is added.

## Safety check and stop conditions

- In local QA mode the server responds HTTP 403 to Stripe webhook, Stripe
  portal, bank application and bank activation writes. Background payment,
  withdrawal and push jobs are also disabled.
- The payment buttons are hidden only when `VITE_FARMPRO_QA_PREVIEW=true`.
- Never expose localhost QA via router port forwarding, public tunnelling,
  public IP or Render. The backend binds to 127.0.0.1 in this mode. The Vite
  dev server is configured for external hosts in the standard project; keep
  the QA PC on a trusted network or use `npm --prefix client run dev -- --host 127.0.0.1`.
- Stop if `/api/health` cannot be reached through localhost, any data belongs
  to a real farm, or a payment request appears.
- Retain separate QA backup and screenshots; no production data or billing.
- This local run is **not** physical smartphone verification and cannot prove
  an actual Standard billing transition. Before PR merge, those release-gate
  checks still need isolated end-to-end verification.
