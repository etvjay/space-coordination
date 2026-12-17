/**
 * Version precondition: evidence rows and verification checks must reference an
 * existing artifact_version_id. A missing version reference fails before any evidence
 * can be treated as valid or stored.
 */

import type { CheckResult } from "./types.ts";

export const IMMUTABLE_VERSION_STATUSES = [
  "submitted",
  "under_review",
  "revision_requested",
  "accepted",
  "rejected",
  "superseded",
] as const;

export function checkArtifactVersionReference(input: {
  artifact_version_id: string;
  existing_artifact_version_ids: string[];
}): CheckResult {
  const versionId = (input.artifact_version_id ?? "").trim();
  if (versionId.length === 0) {
    return {
      check: "artifact_version_exists",
      passed: false,
      code: "ARTIFACT_VERSION_INVALID",
      message: "artifact_version_id is empty.",
      details: { artifact_version_id: input.artifact_version_id },
    };
  }
  if (!input.existing_artifact_version_ids.includes(versionId)) {
    return {
      check: "artifact_version_exists",
      passed: false,
      code: "ARTIFACT_VERSION_NOT_FOUND",
      message: `artifact_version_id "${versionId}" does not reference an existing artifact version.`,
      details: { artifact_version_id: versionId },
    };
  }
  return {
    check: "artifact_version_exists",
    passed: true,
    code: "ARTIFACT_VERSION_FOUND",
    message: `artifact_version_id "${versionId}" references an existing artifact version.`,
    details: { artifact_version_id: versionId },
  };
}

/**
 * Submitted artifact versions are immutable (docs/implementation/02 §4/§6). This helper
 * reports whether a version status is in the immutable part of the lifecycle.
 */
export function isArtifactVersionImmutable(status: string): boolean {
  return (IMMUTABLE_VERSION_STATUSES as readonly string[]).includes(status);
}
