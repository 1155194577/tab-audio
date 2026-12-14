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
