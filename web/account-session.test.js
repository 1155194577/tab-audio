import assert from "node:assert/strict";
import { test } from "node:test";
import { checkoutReturnKey, editorSignInReturn, resolveAccount, takeCheckoutReturn, withAccountTimeout } from "./account-session.js";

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

test("shared Stripe checkout returns to the initiating editor only in its own tab", () => {
  const saved = new Map();
  const storage = () => ({ getItem: key => saved.get(key), removeItem: key => saved.delete(key) });
  const success = new URL("https://tab.test/app?billing=success");
  assert.equal(takeCheckoutReturn(success, storage), null);
  saved.set(checkoutReturnKey, "/video/editor/?tool=timeline#/editor");
  assert.equal(takeCheckoutReturn(new URL("https://tab.test/app"), storage), null);
  assert.equal(takeCheckoutReturn(success, storage), "https://tab.test/video/editor/?tool=timeline&billing=success#/editor");
  assert.equal(takeCheckoutReturn(success, storage), null);
  saved.set(checkoutReturnKey, "/video/editor/#/editor");
  assert.equal(takeCheckoutReturn(new URL("https://tab.test/app?billing=cancelled"), storage), "https://tab.test/video/editor/#/editor");
  saved.set(checkoutReturnKey, "//other.test/video/editor");
  assert.equal(takeCheckoutReturn(success, storage), null);
  assert.equal(saved.size, 0);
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

test("account requests expire and an existing abort signal is forwarded", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const waitForAbort = signal => signal.aborted ? Promise.reject(signal.reason) : new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const timeout = assert.rejects(withAccountTimeout(waitForAbort), { name: "TimeoutError" });
  t.mock.timers.tick(10_000);
  await timeout;

  const caller = new AbortController();
  const reason = new Error("Cancelled by caller");
  const cancelled = assert.rejects(withAccountTimeout(waitForAbort, caller.signal), reason);
  caller.abort(reason);
  await cancelled;
  await assert.rejects(withAccountTimeout(waitForAbort, caller.signal), reason);
});

test("settled account requests clear their timeout and abort listener", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const caller = new AbortController();
  let completedSignal, failedSignal;
  assert.equal(await withAccountTimeout(signal => {
    completedSignal = signal;
    return 42;
  }, caller.signal), 42);
  await assert.rejects(withAccountTimeout(signal => {
    failedSignal = signal;
    throw new Error("Could not connect");
  }, caller.signal), { message: "Could not connect" });
  caller.abort();
  t.mock.timers.tick(10_000);
  assert.equal(completedSignal.aborted, false);
  assert.equal(failedSignal.aborted, false);
});
