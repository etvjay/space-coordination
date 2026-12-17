import { describe, expect, it } from "vitest";
import {
  checkArtifactVersionReference,
  isArtifactVersionImmutable,
} from "../lib/checks/version.ts";

const VERSION_A = "22222222-2222-4222-8222-222222222201";
const VERSION_B = "22222222-2222-4222-8222-222222222202";

describe("artifact version precondition", () => {
  it("passes when the referenced artifact version exists", () => {
    const result = checkArtifactVersionReference({
      artifact_version_id: VERSION_A,
      existing_artifact_version_ids: [VERSION_A, VERSION_B],
    });
    expect(result.passed).toBe(true);
    expect(result.code).toBe("ARTIFACT_VERSION_FOUND");
  });

  it("fails when the referenced artifact version does not exist", () => {
    const result = checkArtifactVersionReference({
      artifact_version_id: "22222222-2222-4222-8222-222222222299",
      existing_artifact_version_ids: [VERSION_A],
    });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("ARTIFACT_VERSION_NOT_FOUND");
  });

  it("fails an empty version id or an empty version table", () => {
    expect(
      checkArtifactVersionReference({
        artifact_version_id: "  ",
        existing_artifact_version_ids: [VERSION_A],
      }).code,
    ).toBe("ARTIFACT_VERSION_INVALID");
    expect(
      checkArtifactVersionReference({
        artifact_version_id: VERSION_A,
        existing_artifact_version_ids: [],
      }).passed,
    ).toBe(false);
  });

  it("classifies immutable lifecycle statuses", () => {
    expect(isArtifactVersionImmutable("draft")).toBe(false);
    for (const status of [
      "submitted",
      "under_review",
      "revision_requested",
      "accepted",
      "rejected",
      "superseded",
    ]) {
      expect(isArtifactVersionImmutable(status)).toBe(true);
    }
  });
});
