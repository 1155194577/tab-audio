import assert from "node:assert/strict";
import { test } from "node:test";
import { editorSignInReturn, resolveAccount } from "./account-session.js";

test("the Authgear callback can only return to the same-origin video editor", () => {
  const origin = "https://tab.test";
  assert.equal(editorSignInReturn(origin + "/video/editor/#/editor", origin), "/video/editor/#/editor");
  assert.equal(editorSignInReturn("/video/editor?tool=timeline#/editor", origin), "/video/editor?tool=timeline#/editor");
  for (const url of [null, "https://[", "/app", "/video/editor-other", "//other.test/video/editor"]) {
    assert.equal(editorSignInReturn(url, origin), null);
  }
});

test("account initialization allows guest history when no stored session exists", async () => {
  const configure = async () => {};
  const signedOut = () => true;
  assert.deepEqual(await resolveAccount(configure, signedOut, async () => null), { guest: true });
  assert.deepEqual(await resolveAccount(configure, signedOut, async () => { throw new Error(); }),
    { failed: true, guest: true });
});

test("a failed restored profile lookup cannot fall back to guest history", async () => {
  let signedOut = false;
  const result = await resolveAccount(async () => {}, () => signedOut, async () => {
    signedOut = true;
    throw new Error();
  });
  assert.deepEqual(result, { failed: true, guest: false });
});

test("an unreadable session is not treated as signed out", async () => {
  assert.deepEqual(await resolveAccount(async () => { throw new Error(); }, () => true, async () => null),
    { failed: true, guest: false });
});
