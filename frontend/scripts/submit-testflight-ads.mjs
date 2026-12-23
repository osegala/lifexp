// Upload-only entry point, deliberately separate from candidate builds.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// A private, reviewed snapshot is an attestation, not an App Store Connect API query.
// Recheck the whole recipient inventory immediately before preparing approval.
export function validateUploadApproval(review, digest, { now = Date.now(), ascAppId } = {}) {
  assert.match(digest, /^[a-f0-9]{64}$/, "An exact IPA SHA-256 is required.");
  assert.equal(review.artifactSha256, digest, "Approval must match the exact IPA.");
  for (const field of ["privacyReviewApproved", "trackingReviewApproved", "appPrivacyDeclarationsApproved",
    "privacyPolicyApproved", "explicitUploadApproved"]) {
    assert.equal(review[field], true, `Missing approval: ${field}`);
  }
  if (review.automaticDistributionDisabled === true) {
    assert.notEqual(review.ownerOnlyAutomaticDistributionApproved, true, "Conflicting distribution approvals.");
    assert.notEqual(review.distributionSnapshot?.internalGroups?.some(group => group.automaticDistributionEnabled === true), true,
      "Enabled automatic distribution cannot be marked disabled.");
    return;
  }
  assert.equal(review.automaticDistributionDisabled, false, "Distribution state must be explicit.");
  assert.equal(review.ownerOnlyAutomaticDistributionApproved, true, "Owner-only automatic distribution requires approval.");
  assert.equal(review.understandsAutomaticDistribution, true, "Acknowledge that Apple may distribute automatically.");
  for (const field of ["approvedGroupId", "approvedOwnerAccountId"]) {
    assert.ok(typeof review[field] === "string" && review[field].trim() === review[field] && review[field].length > 0,
      "Exact private group and owner identifiers are required.");
  }
  const snapshot = review.distributionSnapshot;
  assert.equal(snapshot?.source, "APP_STORE_CONNECT", "An App Store Connect snapshot is required.");
  assert.equal(snapshot.verified, true, "Snapshot must be verified.");
  assert.equal(snapshot.recipientInventoryComplete, true, "All possible recipients must be reviewed.");
  assert.equal(snapshot.artifactSha256, digest, "Snapshot must cover this exact IPA.");
  assert.match(ascAppId ?? "", /^\d+$/, "A verified ASC app ID is required.");
  assert.equal(snapshot.ascAppId, ascAppId, "Snapshot must cover the configured ASC app.");
  assert.ok(typeof snapshot.verifiedAt === "string" && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(snapshot.verifiedAt), "Use a timestamp with a timezone.");
  const age = now - Date.parse(snapshot.verifiedAt);
  assert.ok(Number.isFinite(now) && Number.isFinite(age) && age >= 0 && age <= 30 * 60_000,
    "Snapshot must be no more than 30 minutes old and cannot be future-dated.");
  assert.ok(Array.isArray(snapshot.internalGroups) && snapshot.internalGroups.length === 1, "Exactly one internal group is permitted.");
  const group = snapshot.internalGroups[0];
  assert.equal(group.id, review.approvedGroupId, "Group differs from the approved cohort.");
  assert.equal(group.type, "INTERNAL", "Only an internal group is permitted.");
  assert.equal(group.automaticDistributionEnabled, true, "Snapshot must record enabled automatic distribution truthfully.");
  assert.deepEqual(group.memberAccountIds, [review.approvedOwnerAccountId], "Only the approved owner may receive the build.");
  for (const field of ["externalGroupIds", "externalTesterAccountIds", "otherRecipientAccountIds"]) {
    assert.ok(Array.isArray(snapshot[field]) && snapshot[field].length === 0, "External or other recipients are prohibited.");
  }
  assert.equal(snapshot.publicLinksEnabled, false, "Public-link distribution is prohibited.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [ipa, approval] = process.argv.slice(2);
    assert.ok(ipa && approval && process.argv.length === 4, "Provide an exact IPA and private approval record.");
    const digest = createHash("sha256").update(readFileSync(ipa)).digest("hex");
    const review = JSON.parse(readFileSync(approval, "utf8"));
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const profile = JSON.parse(readFileSync(resolve(root, "eas.json"), "utf8")).submit["testflight-ads"];
    assert.match(profile.ios.ascAppId, /^\d+$/, "An existing verified ASC app ID is required for noninteractive upload.");
    validateUploadApproval(review, digest, { ascAppId: profile.ios.ascAppId });
    const check = spawnSync("python3", [resolve(root, "scripts/check-ios-ad-variant.py"), resolve(ipa), "--variant", "testflight-ads"], { stdio: "inherit" });
    assert.equal(check.status, 0, "IPA variant check failed.");
    const upload = spawnSync("eas", ["submit", "--platform", "ios", "--profile", "testflight-ads", "--path", resolve(ipa), "--non-interactive", "--no-auto-testflight-setup"], { cwd: root, stdio: "inherit" });
    process.exitCode = upload.status ?? 1;
  } catch {
    console.error("BLOCKED: exact-artifact privacy, disclosure, policy, verified distribution and explicit upload approvals are required. No upload was started by this guard.");
    process.exitCode = 1;
  }
}
