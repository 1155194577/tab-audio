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
