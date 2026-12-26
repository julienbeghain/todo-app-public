import type { AuthConfig } from "convex/server";

// Convex trusts a caller's token through this one custom JWT provider: WorkOS AuthKit in production, the local
// signing key of scripts/local-auth.ts on local deployments (ADR-0007). Each deployment sets the three values in
// its environment; Convex refuses to push while one is missing. The audience is the MCP URL the token was made for.
// convex/owner.ts then refuses every caller whose token's subject is not OWNER_ID.
export default {
  providers: [
    {
      type: "customJwt",
      issuer: process.env.AUTH_ISSUER!,
      jwks: process.env.AUTH_JWKS!,
      applicationID: process.env.AUTH_AUDIENCE!,
      algorithm: "RS256",
    },
  ],
} satisfies AuthConfig;
