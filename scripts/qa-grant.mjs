import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { qaSubject } from "../worker/qa-sign-in.js";

const [command, ...extra] = process.argv.slice(2);
if (extra.length || !["issue", "revoke"].includes(command)) {
  console.error("Usage: node scripts/qa-grant.mjs <issue|revoke>");
  process.exit(1);
}
if (!process.env.CLOUDFLARE_API_TOKEN) {
  console.error("Set CLOUDFLARE_API_TOKEN with access to tab-audio-accounts before running this command.");
  process.exit(1);
}

const grant = command === "issue" ? `qag_${randomBytes(32).toString("hex")}` : null;
const digest = grant && createHash("sha256").update(grant).digest("hex");
const sql = grant
  ? `DELETE FROM qa_grants WHERE expires_at <= unixepoch();
     DELETE FROM qa_sessions WHERE expires_at <= unixepoch();
     INSERT INTO qa_grants (digest, expires_at) VALUES ('${digest}', unixepoch() + 600);`
  : `DELETE FROM qa_grants;
     UPDATE qa_sessions SET revoked = 1 WHERE revoked = 0;
     DELETE FROM mcp_keys WHERE subject = '${qaSubject}';
     INSERT INTO qa_audit (event) VALUES ('control_plane_revoke_all');`;
const result = spawnSync("npx", ["--yes", "wrangler@4", "d1", "execute", "tab-audio-accounts", "--remote", "--json", "--command", sql], {
  cwd: new URL("../", import.meta.url), encoding: "utf8",
});
let executed = false;
if (result.status === 0) {
  try {
    const rows = JSON.parse(result.stdout);
    executed = Array.isArray(rows) && rows.length > 0 && rows.every(row => row.success === true);
  } catch { /* Wrangler did not report success. */ }
}
if (!executed) {
  console.error(result.error?.message || result.stderr?.trim() || "Wrangler did not confirm the D1 change.");
  process.exit(1);
}
console.log(grant ?? "Revoked all QA grants, sessions, and the QA MCP key.");
