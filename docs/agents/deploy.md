# Deploys

The live app is deployed from a private copy of this repo, where a merge to `main` runs `.github/workflows/deploy.yml` (ADR-0007). Here that workflow only runs by hand. It runs, in this order, and a failed step stops the steps after it:

1. CI: the same check as a pull request (`.github/workflows/check.yml`).
2. `npx convex deploy` to the Convex production deployment.
3. `fly deploy` to the Fly.io app, on one machine.
4. A smoke check: the live `https://<app>.fly.dev/mcp` must answer 401 to a `POST` with no token.

## The Fly.io app

`fly.toml` runs the app on one always-on machine in London (`lhr`), shared-cpu-1x with 512 MB. Pending sign-ins live in the machine's memory, so the app keeps exactly one machine: the deploy passes `--ha=false`, machines never stop on their own, and nothing scales the app. Do not run `fly scale count` above 1.

The image (`Dockerfile`) runs the Next.js app in production mode, from Next's standalone output, on port 8080. It holds no settings: they come from Fly.io secrets when the machine starts, and a missing one stops the server at start-up (`src/instrumentation.ts`).

Fly's health check calls `/health/live`. It answers 200 without reaching Convex or WorkOS, so an outage of either never takes the only machine out of routing.

`fly.toml` names no app. The deploy passes the `FLY_APP` variable; a local `fly` command takes `--app <app>`.

## Secrets and settings

None of these are in the repo.

**Fly.io secrets**, set with `fly secrets set --app <app> NAME=value`. The server reads them (`src/mcp/sign-in.ts`, `src/backend/convex-http.ts`):

| Name | Value |
| --- | --- |
| `AUTH_ISSUER` | The AuthKit domain, such as `https://<subdomain>.authkit.app` |
| `AUTH_JWKS` | AuthKit's key set: `https://<subdomain>.authkit.app/oauth2/jwks` |
| `AUTH_AUDIENCE` | The public MCP URL: `https://<app>.fly.dev/mcp` |
| `OWNER_ID` | The owner's WorkOS user id |
| `CONVEX_URL` | The production deployment's URL, such as `https://<deployment>.convex.cloud` |

**Convex production environment**, set with `npx convex env set --prod NAME` (the value is read from stdin). Convex reads them (`convex/auth.config.ts`, `convex/owner.ts`), and `npx convex deploy` fails while one is missing:

| Name | Value |
| --- | --- |
| `AUTH_ISSUER` | As on Fly.io |
| `AUTH_JWKS` | As on Fly.io |
| `AUTH_AUDIENCE` | As on Fly.io |
| `OWNER_ID` | As on Fly.io |

**GitHub Actions**, in the repository's settings under Secrets and variables, Actions. The deploy job reads them, and stops before deploying anything while one is missing:

| Name | Kind | Value |
| --- | --- | --- |
| `CONVEX_DEPLOY_KEY` | Secret | A production deploy key, from the Convex dashboard's production deployment settings |
| `FLY_API_TOKEN` | Secret | A deploy token for the app: `fly tokens create deploy --app <app>` |
| `FLY_APP` | Variable | The Fly.io app name; it is not secret |

## WorkOS settings

Set in the WorkOS dashboard, in the Production environment of the `todo-app` project. No config in the repo shows them:

- **Connect, Configuration, CIMD clients:** enabled, so Claude can register.
- **Connect, Configuration, MCP resource indicators:** the public MCP URL, exactly as in `AUTH_AUDIENCE`. Without it, AuthKit puts the environment's client id in a token's audience, and `/mcp` answers 401 to every sign-in. When the URL changes, change it here too.
- **Authentication, Features, Sign-up:** disabled.
- **Authentication, Methods:** at least one enabled; a new project has none. The owner signs in with Magic Auth, a code by email.
- **Users:** the owner's user. Its id is `OWNER_ID`.

## Check the image locally

The image starts with test settings and answers without a real sign-in service or Convex:

```
docker build -t todo-app .
docker run --rm -p 8080:8080 \
  -e AUTH_ISSUER=https://auth.test \
  -e AUTH_JWKS='data:application/json;base64,eyJrZXlzIjpbXX0=' \
  -e AUTH_AUDIENCE=http://localhost:8080/mcp \
  -e OWNER_ID=test-owner \
  -e CONVEX_URL=https://convex.invalid \
  todo-app
curl -i http://localhost:8080/health/live    # 200
curl -i -X POST http://localhost:8080/mcp    # 401, with WWW-Authenticate
```

## Roll back

- Revert the commit on `main`: the workflow deploys the reverted code to Convex and Fly.io.
- Or put an older image back: `fly releases --image --app <app>` lists them, then `fly deploy --image <image> --app <app> --ha=false`. This leaves the Convex functions as they are.
