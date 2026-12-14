import { authenticateQA, qaSubject } from "./qa-sign-in.js";

export const issuer = "https://close-ikw51q.authgear.cloud";
export const clientID = "608c674cedea220a";

let jwks;
let expiresAt = 0;

async function keys() {
  if (Date.now() < expiresAt) return jwks;
  const discovery = await fetch(`${issuer}/.well-known/openid-configuration`);
  if (!discovery.ok) throw new Error("Authgear discovery failed");
  const metadata = await discovery.json();
  const uri = new URL(metadata.jwks_uri);
  if (metadata.issuer !== issuer || uri.origin !== issuer) throw new Error("Invalid Authgear discovery");
  const response = await fetch(uri);
  if (!response.ok) throw new Error("Authgear signing keys unavailable");
  jwks = (await response.json()).keys;
  expiresAt = Date.now() + 5 * 60_000;
  return jwks;
}

const bytes = (part) => Uint8Array.from(atob(part.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
const json = (part) => JSON.parse(new TextDecoder().decode(bytes(part)));

export async function authenticate(request, db) {
  const accessToken = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (accessToken?.startsWith("qa_")) return authenticateQA(db, accessToken);
  const idToken = request.headers.get("X-Authgear-ID-Token");
  if (!accessToken || !idToken) return null;
  // Authgear's default access token is opaque. Validate the client-bound ID token
  // and require a live access token for the same subject via UserInfo.
  const parts = idToken.split(".");
  let header, claims, signature;
  try {
    if (parts.length !== 3) return null;
    header = json(parts[0]);
    claims = json(parts[1]);
    signature = bytes(parts[2]);
  } catch { return null; }
  const now = Date.now() / 1000;
  const audience = claims?.aud;
  const audienceMatches = audience === clientID ||
    (Array.isArray(audience) && audience.includes(clientID) && (audience.length === 1 || claims.azp === clientID));
  if (header?.alg !== "RS256" || typeof header.kid !== "string" || claims?.iss !== issuer ||
      !audienceMatches || (claims.azp !== undefined && claims.azp !== clientID) ||
      typeof claims.sub !== "string" || !claims.sub || claims.sub === qaSubject ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60) return null;
  const jwk = (await keys()).find(key => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) return null;
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
  if (!await crypto.subtle.verify(algorithm, key, signature, new TextEncoder().encode(parts.slice(0, 2).join(".")))) return null;

  const response = await fetch(`${issuer}/oauth2/userinfo`, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (response.status === 400 || response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error("Authgear UserInfo unavailable");
  const user = await response.json();
  return claims.sub === user.sub ? user : null;
}
