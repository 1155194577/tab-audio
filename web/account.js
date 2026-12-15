import authgear, { SessionState } from "@authgear/web";
import { useCallback, useEffect, useRef, useState } from "react";
import { clientID, issuer } from "../worker/auth.js";
import { checkoutReturnKey, editorSignInReturn, resolveAccount, withAccountTimeout } from "./account-session.js";
import { clearQASession, qaAccountRequest, readQASession, restoreQASession } from "./qa-session.js";

const redirectURI = window.location.origin;
const logoutURI = `${redirectURI}/`;
const stateKey = "tab-audio-auth-state";
const editorReturnKey = "tab-audio-auth-editor-return";
let initialized;

async function authFetch(request) {
  let body;
  // The SDK derives the callback URI from location and adds a trailing slash.
  // Authgear compares it with the exact URI sent in the authorization request.
  if (request.url === `${issuer}/oauth2/token` && request.method === "POST") {
    const form = new URLSearchParams(await request.clone().text());
    if (form.get("grant_type") === "authorization_code" && form.get("redirect_uri") === logoutURI) {
      form.set("redirect_uri", redirectURI);
      body = form.toString();
    }
  }
  return withAccountTimeout(async signal => {
    const response = await fetch(request, { body, signal });
    await response.clone().arrayBuffer();
    return response;
  }, request.signal);
}

export function initialize() {
  if (initialized) return initialized;
  const attempt = (async () => {
    const callback = new URL(window.location.href);
    const returning = callback.pathname === "/" && (callback.searchParams.has("code") || callback.searchParams.has("error"));
    if (!returning) {
      const session = readQASession();
      if (session) {
        const qa = await withAccountTimeout(signal => restoreQASession(session,
          session => fetch(...qaAccountRequest(redirectURI, "/api/usage", { signal }, session)),
          () => clearQASession(window.sessionStorage)));
        if (qa) return qa;
      }
    }
    let editorReturn;
    try {
      return await resolveAccount(
        () => authgear.configure({ clientID, endpoint: issuer, fetch: authFetch }),
        () => authgear.sessionState === SessionState.NoSession,
        async () => {
          if (returning) {
            const state = sessionStorage.getItem(stateKey);
            if (!state || state !== callback.searchParams.get("state")) throw new Error("Unexpected sign-in response");
            const returnPath = editorSignInReturn(sessionStorage.getItem(editorReturnKey), redirectURI);
            if (returnPath && callback.searchParams.get("error") === "access_denied") {
              editorReturn = returnPath;
              return null;
            }
            const { userInfo } = await authgear.finishAuthentication();
            editorReturn = returnPath;
            return userInfo;
          }
          if (authgear.sessionState === SessionState.Authenticated) return authgear.fetchUserInfo();
          return null;
        },
      );
    } finally {
      if (returning) {
        sessionStorage.removeItem(stateKey);
        sessionStorage.removeItem(editorReturnKey);
        for (const key of ["code", "state", "error", "error_description", "iss"]) callback.searchParams.delete(key);
        callback.pathname = "/app";
        history.replaceState(history.state, "", callback);
        if (editorReturn) window.location.replace(editorReturn);
      }
    }
  })().then(result => {
    if (result.failed && initialized === attempt) initialized = undefined;
    return result;
  }, () => {
    if (initialized === attempt) initialized = undefined;
    return { failed: true };
  });
  return initialized = attempt;
}

export async function accountFetch(path, options = {}) {
  const qa = readQASession();
  if (qa) return fetch(...qaAccountRequest(redirectURI, path, options, qa));
  await authgear.refreshAccessTokenIfNeeded();
  let idToken = authgear.getIDTokenHint();
  let expiresAt;
  try {
    expiresAt = JSON.parse(atob(idToken.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"))).exp;
  } catch { /* Refresh missing or unreadable ID tokens. */ }
  if (!expiresAt || expiresAt <= Date.now() / 1000 + 30) {
    await authgear.refreshIDToken();
    idToken = authgear.getIDTokenHint();
  }
  const headers = { Authorization: `Bearer ${authgear.accessToken}`, "X-Authgear-ID-Token": idToken, ...options.headers };
  if (options.signal?.aborted) throw options.signal.reason;
  return fetch(path, { ...options, headers });
}

async function api(path, method = "GET", options = {}) {
  const response = await accountFetch(path, { ...options, method });
  const body = await response.json();
  return { ok: response.ok, status: response.status, body };
}

export async function mcpKey(method) {
  const result = await api("/api/mcp/key", method);
  if (!result.ok) throw new Error("Could not manage the MCP key. Try again.");
  return result.body;
}

export function useAccount(confirmNavigation, enabled = true) {
  const [user, setUser] = useState(null);
  const [usage, setUsage] = useState(null);
  const [ready, setReady] = useState(!enabled);
  const [guestHistory, setGuestHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const requestNumber = useRef(0);

  const refreshUsage = useCallback(async () => {
    if (!enabled) return;
    const latest = ++requestNumber.current;
    try {
      const result = await api("/api/usage");
      if (latest !== requestNumber.current) return;
      if (!result.ok) throw new Error();
      setUsage(result.body);
      setError(null);
    } catch {
      if (latest === requestNumber.current) setError("Could not load account usage. Try again.");
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setReady(true);
      return;
    }
    let active = true;
    initialize().then(({ profile, guest, failed, initialUsage }) => {
      if (!active) return;
      setUser(profile ?? null);
      setGuestHistory(Boolean(guest));
      setRestoreFailed(Boolean(failed && !guest));
      if (failed) setError("Could not check your sign-in. Try again.");
      if (initialUsage) setUsage(initialUsage);
      else if (profile) void refreshUsage();
      else setUsage(null);
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [enabled, refreshUsage, restoreAttempt]);

  useEffect(() => {
    if (!enabled) return;
    const restore = event => {
      if (!event.persisted) return;
      initialized = undefined;
      requestNumber.current++;
      setRestoreAttempt(attempt => attempt + 1);
    };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, [enabled]);

  const retryRestore = () => {
    setReady(false);
    setError(null);
    setRestoreAttempt(attempt => attempt + 1);
  };

  const signIn = async () => {
    if (!confirmNavigation()) return;
    setBusy(true);
    setError(null);
    try {
      if (readQASession()) {
        await authgear.configure({ clientID, endpoint: issuer, fetch: authFetch });
        clearQASession(window.sessionStorage);
      }
      const state = crypto.randomUUID();
      sessionStorage.setItem(stateKey, state);
      const editorReturn = editorSignInReturn(window.location.href, redirectURI);
      if (editorReturn) sessionStorage.setItem(editorReturnKey, editorReturn);
      else sessionStorage.removeItem(editorReturnKey);
      await authgear.startAuthentication({ redirectURI, state, page: "login", oauthProviderAlias: "google" });
    } catch {
      setError("Could not start Google sign-in. Try again.");
      setBusy(false);
    }
  };

  const signOut = async () => {
    if (!confirmNavigation()) return;
    setBusy(true);
    setError(null);
    try {
      const qa = readQASession();
      if (qa) {
        const response = await fetch(...qaAccountRequest(redirectURI, "/api/qa/logout", { method: "POST" }, qa));
        if (!response.ok) throw new Error("Could not revoke QA session");
        clearQASession(window.sessionStorage);
      } else {
        await authgear.logout({ redirectURI: logoutURI });
      }
      // Drop the cache so a later initialize() re-runs configuration and session checks.
      initialized = undefined;
      requestNumber.current++;
      setUser(null);
      setUsage(null);
      window.location.assign(logoutURI);
    } catch {
      setError("Could not sign out. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const requestPlan = async (body, signal) => {
    const latest = ++requestNumber.current;
    const result = await api("/api/plan", "POST", {
      body, headers: { "Content-Type": "application/json" }, signal,
    });
    const usage = result.status === 429 ? result.body : result.body?.usage;
    if (usage && latest === requestNumber.current) {
      setUsage(usage);
      setError(null);
    }
    return result.ok ? result.body : null;
  };

  const openBilling = async action => {
    if (!confirmNavigation()) return;
    setBusy(true);
    setError(null);
    try {
      const editorReturn = editorSignInReturn(window.location.href, redirectURI);
      const returnTo = editorReturn ? "?returnTo=video-editor" : "";
      const result = await api(`/api/billing/${action}${returnTo}`, "POST");
      if (result.ok || (action === "checkout" && result.status === 409 && result.body.url)) {
        if (action === "checkout" && result.ok) {
          if (editorReturn) sessionStorage.setItem(checkoutReturnKey, editorReturn);
          else sessionStorage.removeItem(checkoutReturnKey);
        }
        window.location.assign(result.body.url);
      }
      else setError(result.status === 503 ? "Billing is unavailable right now." : result.body.error);
    } catch {
      setError("Could not open Stripe. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return { user, usage, ready, guestHistory, busy, error, restoreFailed, retryRestore, refreshUsage, signIn, signOut, requestPlan, openBilling };
}
