import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmAccountNavigation } from "./account-navigation.js";

test("account navigation only prompts when edits are not yet saved", () => {
  for (const state of ["clean", "saved", undefined]) {
    assert.equal(confirmAccountNavigation(state, () => assert.fail("Unexpected confirmation")), true);
  }
  for (const state of ["dirty", "saving", "failed"]) {
    assert.equal(confirmAccountNavigation(state, () => false), false);
    assert.equal(confirmAccountNavigation(state, () => true), true);
  }
});
