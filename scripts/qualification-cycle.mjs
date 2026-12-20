import assert from "node:assert/strict";
import { releaseName } from "./qualification-plan.mjs";

// Project names and requirement keys need a short, human-readable build label.
// Always compare the complete identity when opening or updating a release.
export function cycle(identity) {
  assert.match(identity, /^[a-f0-9]{64}$/);
  const suffix = identity.slice(0, 12).toUpperCase();
  const marker = "Candidate SHA-256 " + identity;
  return {
    suffix,
    projectName: "TestImprint qualification · " + suffix,
    tracker: "build/qualification/trackers/" + identity + ".json",
    description: marker + "\nRecord QA, Product and Dev decisions separately. Keep this release active until every check passes.",
    check(release) {
      assert.equal(release.name, releaseName);
      assert.equal(release.status, "active", "The qualification release is not active.");
      assert.equal(release.description?.split("\n")[0], marker, "The release belongs to a different candidate.");
    },
  };
}
