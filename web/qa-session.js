const storageKey = "tab-audio-qa-session";
const tokenPattern = /^qa_[a-f0-9]{64}$/;

export function readQASession(getStorage = () => window.sessionStorage) {
  try {
    const session = JSON.parse(getStorage().getItem(storageKey));
    return valid(session) ? session : null;
  } catch {
    return null;
  }
}

function valid(session) {
  return typeof session?.token === "string" && tokenPattern.test(session.token) && Number.isSafeInteger(session.expiresAt);
}

export function saveQASession(storage, session) {
  if (!valid(session)) throw new Error("Invalid QA session");
  storage.setItem(storageKey, JSON.stringify({ token: session.token, expiresAt: session.expiresAt }));
}

export function clearQASession(storage) {
  storage.removeItem(storageKey);
}

export async function restoreQASession(session, loadUsage, clear, now = Date.now() / 1000) {
  if (!session) return null;
  if (session.expiresAt > now) {
    const response = await loadUsage(session);
    if (response.ok) return { profile: { name: "QA tester", qa: true }, initialUsage: await response.json() };
    if (response.status !== 401) return { failed: true };
  }
  clear();
  return null;
}

export function qaAccountRequest(origin, path, options, session) {
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error("QA credentials are only for Tab Audio");
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${session.token}`);
  headers.delete("X-Authgear-ID-Token");
  return [url, { ...options, headers, redirect: "error", credentials: "omit" }];
}
