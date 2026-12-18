# PR #1128 — Free 10-head inline Standard guide: pre-release QA

## Release gate

Do not merge this draft PR, deploy it to production, touch a real farmer's data,
or create a real Stripe charge or bank transfer application until all checks
below are confirmed with a **disposable test farm** on a **non-production** app.

PR head must match the deployed test build exactly. Record commit SHA and date.
No independent non-production deployment or test login is provisioned by this PR.

## Test isolation prerequisites

- Dedicated test build of this PR (not the production Render service).
- Dedicated test farm ID and test account only; never reuse a real farm/account.
- Test device/browser with a separate profile so its IndexedDB is isolated.
- Outbound cloud synchronization to **production** must be disabled; use isolated
  staging APIs or deliberate mocked responses. In development mode, selecting
  Standard enables `multiDeviceSync`. Merely adding `?devPlan=standard` is
  **not** proof that real subscription upgrade works safely.
- Plan changes must **not** call live Stripe payment links, bank-transfer
  application endpoints or production admin subscription operations.
- Save an independent test-only JSON backup and record the farm ID. Do not use
  Clear Storage / uninstall / re-register / switch farm ID between phases.
- If a safe non-production upgrade mechanism is unavailable, **STOP**. Never
  substitute a production purchase as a test.

## Evidence checklist (screenshots with fake animal identities only)

- [ ] Free, nine breeding females: no Standard guide in the breeding cattle list.
- [ ] Free, ten breeding females: exactly one line above the list:
      `11頭目も管理したい方へ。Standardなら繁殖雌牛50頭まで登録できます。［Standardを見る］`
- [ ] Click `［Standardを見る］`: existing `/paid-plan?plan=standard` page.
      No popup, charge, subscription or auto-application.
- [ ] Free with nine breeding females and one growing heifer: no guide;
      registering a tenth breeding female is allowed.
- [ ] Free with ten breeding females: eleventh breeding female is rejected;
      existing ten and breeding records unchanged.
- [ ] Before switching, photograph/capture fake cattle list (all ten IDs) and
      an existing artificial breeding history record. Record test farm ID.
- [ ] Switch **only the disposable test account** to Standard without payment,
      preserving the exact farm ID and device/browser profile.
- [ ] Reopen breeding cattle list: original ten cows and artificial breeding
      history are still present; guide no longer displayed.
- [ ] Register the eleventh breeding female through the app's **actual new
      cattle form**; reopen list and chart; confirm exactly eleven distinct cows.
- [ ] Recheck original history, no duplicates, no changes to original IDs.
- [ ] Inspect sync status: no silent overwrites; any pending sync must be
      separately investigated and not reported as success.
- [ ] Verify zero Stripe charges, bank transfer requests and production writes.

## Fail/stop and follow-up

Any missing original cow/history, duplicated ear-tag, cloud warning, changed
farm ID or unexpected payment is a failed release gate. Keep production untouched,
retain the test backup, record redacted screenshot/log and investigate in a
separate fix. Unit tests and GitHub Actions passing do **not** replace this QA.

## CI evidence

The PR CI exercises fake IndexedDB, the actual `createCattle` function and the
isolated notice component; it does **not** exercise a real account upgrade,
production subscription backend or a physical phone.
