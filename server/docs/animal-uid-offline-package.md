# #947 — offline legacy animal UID package, preparation only

This is an operator-only command, not a server route or normal app startup.
It supports ordinary farm identifiers on a detached copy, with an independent
Ed25519 review signature and exact device/ledger evidence. It does NOT
install a package, stop a service, authorize a migration, or apply a receipt
on devices. Do not point it at active storage or use a real farm in CI.

## Preconditions (separately approved before any real data is used)
- Independently verify the active farm owner and account/withdrawal status,
  current deployment and all writers stopped; collect fresh device exports
  and an immutable complete detached farm directory. The script does not
  establish these facts or issue approvals. Never copy credentials or logs
  into the farm directory. Resolve related histories, reference ambiguity,
  pending records, and version differences before approving any selection.
- Reviewer records explicit eligible selections, related history findings, and
  exact original hashes. No automated candidate selection, deduplication,
  financial edits or repair. Separate reviewer-controlled private key;
  independent operator pins SHA-256 of public SPKI DER and exact signed
  approval bytes. The private key must never be in the command config.
- Place the source farm directory (basename equal to signed farm ID) outside
  the active runtime root and /var/data. Output parent must be private (0700),
  on a different mounted filesystem, not a nested source/target path. Different
  device IDs are a minimal check, not proof of physical durability or a remote
  backup. The operator must independently establish the storage guarantee.

## Inputs and flow
Explicit CLI only: run from server with the local tsx loader:
`FARMPRO_UID_OFFLINE_PREPARE=true node --import tsx src/animalUidOfflinePackage.ts preview /private/request.json`
(similar with prepare). Set the independently obtained
FARMPRO_UID_REVIEW_KEY_SHA256 and FARMPRO_UID_APPROVAL_SHA256 in the trusted
operator environment; do not derive trust from the request itself.

Private request JSON fields: sourceDir, outputRoot, approvalRaw (exact JSON
string), reviewedHistoryRaw (exact JSON string), signature (base64 of
Ed25519 signature of approvalRaw), reviewPublicKey (PEM), deviceExports
(pc and phone exact JSON strings). Do not commit config, exports, review,
signature, real identifiers or generated packages to a repository.

Signed approval fields: format farmpro-uid-offline-package-approval-v1,
purpose prepare-only, farmId, ownerId, operationId, issuedAt and expiresAt
(UTC ISO timestamps; maximum 30 minutes), deviceRawSha256.pc/phone,
reviewedRelatedHistorySha256, ownerVerified and relatedHistoryVerified
(both independently attested true), approval (existing
farmpro-uid-execution-approval-v1 with matching IDs, exact whole directory
manifest, canonical device store hashes and explicit selections/revisions).
Related review document format farmpro-uid-related-history-review-v1,
farmId, ownerId, operationId, result eligible and nonempty findings. These
attestations are not automatic proof of historical relationship validity.

Preview reads only. Prepare creates a new uid-package-OP directory, with the
original and migrated complete trees, signed approval and related review,
manifest, and COMPLETE (exact manifest SHA-256). It verifies every original
and output file, and checks unchanged source again before completion. Only
selected ledger rows may acquire an animalUid and incremented revision.
No financial, stock, history or other unrelated files change. A partial
package lacks COMPLETE and cannot be retried in-place. Do not remove a
partial package before investigation; reapprove a new operation ID.
One-use is enforced per output directory; no global usage ledger is
provided, so preparing the same authorization elsewhere does not authorize
installation anywhere.

Independent verification:
`FARMPRO_UID_OFFLINE_PREPARE=true node --import tsx src/animalUidOfflinePackage.ts verify /private/uid-package-OP`
with FARMPRO_UID_PACKAGE_MANIFEST_SHA256 obtained from the trusted operator
outside the package. Check both trees and package contents; no installation
permission is granted by verification. Keep original bytes and the pinned
manifest on independently retained storage.

## Hard stop before deployment / real migration
There is deliberately no live directory swap, active-disk write or client
receipt in this command. Separate approved cutover work must prove all
writers stopped (including workers and direct scripts), validate the active
farm against the exact original tree, establish durable independent retention,
verify the package and authenticated device transition, and validate rollback
without overwriting newer data. The synthetic executor/receipt guards remain
unchanged. Never use this preparation signature as an install authorization.
