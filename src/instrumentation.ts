import { readSignInSettings } from "@/mcp/sign-in";

// Runs once when the server starts: a missing sign-in setting stops it here, naming the setting, so the
// /mcp endpoint never serves without its lock. A throw would only be logged, so the process exits.
// The routes run on Node.js; the Edge build has no process to stop.
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      readSignInSettings(process.env);
    } catch (error) {
      console.error((error as Error).message);
      process.exit(1);
    }
  }
}
