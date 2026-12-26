// Local sign-in for development and Scenarios. Local Convex deployments trust a signing key made once per
// machine and kept out of git, in ~/.config/todo-app/; production trusts WorkOS AuthKit instead (ADR-0007).
//   node scripts/local-auth.ts env [audience]    the settings a local deployment needs, as NAME=value lines
//   node scripts/local-auth.ts token [audience] [client]  a token for the owner, signed with the local key
// The audience is the MCP URL the token is for; it defaults to the dev server's. The client is the OAuth client id the
// token names, as AuthKit names the Claude client it signed in: the Todo tools group each client's calls into Traces.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type JsonWebKey } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LOCAL_ISSUER = "https://todo-app.localhost";
export const LOCAL_OWNER_ID = "local-owner";
export const DEV_AUDIENCE = "http://localhost:3100/mcp";
export const LOCAL_CLIENT_ID = "local-claude-code";
const KEY_ID = "local";
const KEY_FILE = path.join(homedir(), ".config", "todo-app", "local-signing-key.json");
const TOKEN_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

/** The local private key, made on first use. Two first uses at once keep the key written first. */
function privateJwk(): JsonWebKey {
  try {
    return JSON.parse(readFileSync(KEY_FILE, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(path.dirname(KEY_FILE), { recursive: true, mode: 0o700 });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  try {
    writeFileSync(KEY_FILE, JSON.stringify(privateKey.export({ format: "jwk" })), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return JSON.parse(readFileSync(KEY_FILE, "utf8"));
}

/** The Convex deployment settings that trust the local key, for tokens with this audience. */
export function localSettings(audience = DEV_AUDIENCE): Record<string, string> {
  const { kty, n, e } = createPublicKey({ key: privateJwk(), format: "jwk" }).export({ format: "jwk" });
  const keySet = JSON.stringify({ keys: [{ kty, n, e, kid: KEY_ID, alg: "RS256", use: "sig" }] });
  return {
    AUTH_ISSUER: LOCAL_ISSUER,
    AUTH_JWKS: `data:text/plain;charset=utf-8;base64,${Buffer.from(keySet).toString("base64")}`,
    AUTH_AUDIENCE: audience,
    OWNER_ID: LOCAL_OWNER_ID,
  };
}

/** A token for the owner with this audience, issued to this Claude client, signed with the local key. */
export function localToken(audience = DEV_AUDIENCE, clientId = LOCAL_CLIENT_ID): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = part({ alg: "RS256", typ: "JWT", kid: KEY_ID });
  const claims = part({ iss: LOCAL_ISSUER, sub: LOCAL_OWNER_ID, aud: audience, client_id: clientId, iat: now, exp: now + TOKEN_LIFETIME_SECONDS });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), createPrivateKey({ key: privateJwk(), format: "jwk" }));
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, audience, clientId] = process.argv.slice(2);
  if (command === "env") {
    for (const [name, value] of Object.entries(localSettings(audience))) console.log(`${name}=${value}`);
  } else if (command === "token") {
    console.log(localToken(audience, clientId));
  } else {
    console.error("Usage: node scripts/local-auth.ts env [audience] | token [audience] [client]");
    process.exit(1);
  }
}
