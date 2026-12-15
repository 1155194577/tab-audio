import { authenticate } from "./auth.js";

export const shellPath = "/api/video-editor-shell";
const routes = { [`${shellPath}/run`]: ["POST", "/v1/run"], [`${shellPath}/files`]: ["GET", "PUT", "/v1/files"] };
const fileLimit = 100 * 1024 * 1024;

const json = (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
// `unavailable` tells the editor to use its in-browser shell instead.
const unavailable = error => json({ error, unavailable: true }, 503);

async function shellUser(sub) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tab-audio-shell:${sub}`));
  return [...new Uint8Array(digest).slice(0, 16)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Proxies the editor's shell to the sandbox server for the authenticated user. */
export async function handleEditorShell(request, env, url) {
  const route = routes[url.pathname];
  if (!route) return json({ error: "Not found" }, 404);
  const upstreamPath = route.at(-1);
  if (!route.slice(0, -1).includes(request.method)) return json({ error: "Method not allowed" }, 405);
  if (!env.SHELL_SANDBOX_URL || !env.SHELL_SANDBOX_TOKEN) return unavailable("The server shell is not configured.");
  let user;
  try { user = await authenticate(request, env.DB); } catch { return unavailable("Account service unavailable"); }
  if (!user) return json({ error: "Sign in required" }, 401);
  if (env.SHELL_LIMIT && !(await env.SHELL_LIMIT.limit({ key: user.sub })).success) {
    return json({ error: "Too many shell requests. Wait a minute and try again." }, 429);
  }
  const contentLength = request.headers.get("Content-Length");
  const length = Number(contentLength ?? 0);
  if (request.method === "PUT" && (contentLength === null || !/^\d+$/.test(contentLength))) return json({ error: "Include the file size." }, 411);
  if (length > fileLimit) return json({ error: "The shell copies files up to 100 MB." }, 413);
  const headers = {
    Authorization: `Bearer ${env.SHELL_SANDBOX_TOKEN}`,
    "X-Shell-User": await shellUser(user.sub),
    ...(request.method === "GET" ? {} : { "Content-Type": request.headers.get("Content-Type") ?? "application/octet-stream", "Content-Length": String(length) }),
  };
  let upstream;
  try {
    upstream = await fetch(new URL(upstreamPath + url.search, env.SHELL_SANDBOX_URL), {
      method: request.method, headers, body: request.method === "GET" || (request.method === "PUT" && length === 0) ? undefined : request.body,
    });
  } catch {
    return unavailable("The server shell is unreachable.");
  }
  if (upstream.status === 401 || upstream.status >= 500) return unavailable("The server shell is unavailable.");
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { "Content-Type": upstream.headers.get("Content-Type") ?? "application/octet-stream", "Cache-Control": "no-store" },
  });
}
