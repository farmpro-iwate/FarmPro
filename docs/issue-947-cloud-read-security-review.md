# Issue #947 — Cloud read-only audit security review

Reviewed against branch `audit/issue-947-cross-snapshot` after CI run 46803621036.

## Confirmed code path

- `server/src/app.ts` mounts `app.use('/api', requireAuth)` **before** mounting `/api/cattle` and `/api/calves`.
- `server/src/authMiddleware.ts` requires a bearer token, calls `verifyToken`, rechecks the token inside `withFarmRequest(user.farmId, ...)`, and uses `runWithFarm(current.farmId, next)`.
- `server/src/farmContext.ts` makes the authenticated farm ID available through AsyncLocalStorage.
- `server/src/calfSyncStore.ts` and `server/src/cattleRecordSyncStore.ts` use farm-aware storage via `currentFarmId`.
- The newly created cloud audit adapter calls only GET `/api/calves/record-sync` and GET `/api/cattle/record-sync` and checks auth context around each response.

## What this DOES NOT prove

- Static inspection is not a penetration test. Farm isolation must still have dedicated cross-account integration tests before a real-farm audit is authorized.
- The two GET requests are not atomic and do not produce a common server revision; overlapping writes may yield a mixed-time comparison.
- Both APIs return full records before the client-side allowlist removes non-identity fields. Therefore **server-to-device network transfer still contains other farm-record fields**; the pure in-memory filtering only reduces the resulting audit report. Do not claim the network response is identity-only.
- The client-side `cloudEnabled` check is not a substitute for an explicit server-side paid-plan authorization check for the read-only diagnostic workflow.
- These checks do not validate the final canonical animal identity or herd headcount.

## Approval gates before production diagnostics

1. Server integration tests proving farm A's bearer token cannot access farm B's record-sync data for both cattle and calves.
2. Add a server-side identity-only, farm-scoped audit endpoint or equivalent private controlled mechanism, to avoid fetching unnecessary fields for this diagnostic.
3. Establish capture epoch/version or server-side point-in-time consistency protocol, or keep every cross-source comparison explicitly provisional.
4. Keep actual farm identifiers and records out of GitHub Issues, PR descriptions and CI logs.
5. Maintain draft/unmerged state; do not deploy, sync, repair or migrate on the basis of this review.

Status: static review only, no server endpoint added, no farm data inspected, no production changes.