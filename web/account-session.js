export function editorSignInReturn(value, origin) {
  if (!value) return null;
  try {
    const url = new URL(value, origin);
    return url.origin === origin && ["/video/editor", "/video/editor/"].includes(url.pathname)
      ? url.pathname + url.search + url.hash : null;
  } catch {
    return null;
  }
}

export const checkoutReturnKey = "tab-audio-checkout-editor-return";

export function takeCheckoutReturn(url, getStorage) {
  const status = url.searchParams.get("billing");
  if (url.pathname !== "/app" || !["success", "cancelled"].includes(status)) return null;
  let editor;
  try {
    const storage = getStorage();
    editor = editorSignInReturn(storage.getItem(checkoutReturnKey), url.origin);
    storage.removeItem(checkoutReturnKey);
  } catch {
    return null;
  }
  if (!editor) return null;
  const destination = new URL(editor, url.origin);
  if (status === "success") destination.searchParams.set("billing", status);
  return destination.href;
}

export async function resolveAccount(configure, isSignedOut, loadProfile) {
  let signedOut = false;
  try {
    await configure();
    signedOut = isSignedOut();
    const profile = await loadProfile();
    return profile ? { profile } : { guest: signedOut && isSignedOut() };
  } catch {
    return { failed: true, guest: signedOut && isSignedOut() };
  }
}
