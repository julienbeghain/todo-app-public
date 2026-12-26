import { createRemoteJWKSet, errors, jwtVerify } from "jose";

// The sign-in rule of the /mcp endpoint (ADR-0007): a request needs an access token signed by a key in the issuer's
// published key set, made for this server's resource, not expired, and not an agent-profile token, whose subject is
// the owner. Production trusts WorkOS AuthKit; local runs trust the local signing key of scripts/local-auth.ts.

/** The settings, by the names a Convex deployment gives them too (convex/auth.config.ts, convex/owner.ts). */
const SETTINGS = {
  issuer: "AUTH_ISSUER",
  keySetUrl: "AUTH_JWKS",
  resource: "AUTH_AUDIENCE",
  ownerId: "OWNER_ID",
} as const;

export type SignInSettings = Record<keyof typeof SETTINGS, string>;

/** Reads the settings from the environment, and throws naming each one that is missing: there is no open fallback. */
export function readSignInSettings(env: Record<string, string | undefined>): SignInSettings {
  const missing = Object.values(SETTINGS).filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`The /mcp endpoint cannot start: set ${missing.join(", ")}.`);
  return Object.fromEntries(Object.entries(SETTINGS).map(([key, name]) => [key, env[name]])) as SignInSettings;
}

/**
 * 200: the owner. 401: no token, or a refused one, so the client signs in. 403: a valid token for someone else.
 * 503: the key set could not be fetched, which is no reason to sign in again.
 */
export type Verdict = { status: 200; token: string; clientId: string } | { status: 401 | 403 | 503 };

export type TokenChecker = {
  /** The exact public MCP URL: the audience of the tokens this server accepts. */
  resource: string;
  /** The authorization server that issues them. */
  issuer: string;
  /** The verdict on a request's `Authorization` header. */
  check(authorization: string | null): Promise<Verdict>;
};

export function createTokenChecker(env: Record<string, string | undefined>): TokenChecker {
  const { issuer, keySetUrl, resource, ownerId } = readSignInSettings(env);
  // Made once: it caches the issuer's keys across requests.
  const keys = createRemoteJWKSet(new URL(keySetUrl));
  return {
    resource,
    issuer,
    async check(authorization) {
      const token = /^Bearer (\S+)$/i.exec(authorization ?? "")?.[1];
      if (!token) return { status: 401 };
      try {
        const { payload } = await jwtVerify(token, keys, { issuer, audience: resource, algorithms: ["RS256"], requiredClaims: ["exp"] });
        // Agent-profile tokens come from the same issuer, signed with the same keys; only user tokens act as the owner.
        if (payload.sub_profile === "ai_agent") return { status: 401 };
        // The Claude client the token was issued to (RFC 9068 requires the claim): the Todo tools group its calls into Traces.
        const clientId = payload.client_id;
        if (typeof clientId !== "string" || clientId === "") return { status: 401 };
        return payload.sub === ownerId ? { status: 200, token, clientId } : { status: 403 };
      } catch (error) {
        return { status: unreachableKeys(error) ? 503 : 401 };
      }
    },
  };
}

// A refused token is a jose error about the token. A timeout, an unreadable key set or a network failure while
// fetching the keys is the server's problem. jose throws a plain JOSEError, not a subclass, when the key set
// answers a status other than 200 or a body that is not JSON.
function unreachableKeys(error: unknown): boolean {
  if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid) return true;
  if (error instanceof Error && error.constructor === errors.JOSEError) return true;
  return !(error instanceof errors.JOSEError);
}
