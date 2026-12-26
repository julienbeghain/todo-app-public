// Runs every Scenario in scenario/scenarios/ against a second, anonymous local Convex
// deployment (the test database) and a second `next dev` pointed at it. On demand only:
//   pnpm scenarios [name-filter] [--repeat N]
// The owner's deployment is never touched: the URL comes from scenario/.env.local alone.
// The runner and Claude sign in as the owner with a token from the local signing key (scripts/local-auth.ts),
// which the Scenario server and deployment are set to trust: the same sign-in and Convex check as production,
// with no off switch.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { localSettings, localToken } from "../scripts/local-auth.ts";
import { claudeArgs, parseClaudeOutput, summarise, type Scenario } from "./lib.ts";

const SCENARIO_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(SCENARIO_DIR);
const CONVEX_PORT = Number(process.env.SCENARIO_CONVEX_PORT ?? 3412); // site port is the next one
const NEXT_PORT = Number(process.env.SCENARIO_NEXT_PORT ?? 3140);
// Opus by default: the owner talks to Opus, and Sonnet saves "every week" without asking how to count.
const MODEL = process.env.SCENARIO_MODEL ?? "opus";
const MCP_URL = `http://127.0.0.1:${NEXT_PORT}/mcp`;
// The runner and Claude sign in as two Claude clients, so the runner's seeding and checks stay out of Claude's Traces.
const AUTHORIZATION = { Authorization: `Bearer ${localToken(MCP_URL, "scenario-runner")}` };
const AGENT_AUTHORIZATION = { Authorization: `Bearer ${localToken(MCP_URL, "scenario-claude")}` };

const children: ChildProcess[] = [];
const work = mkdtempSync(path.join(tmpdir(), "scenario-"));

/** Starts a long-running child in its own process group so that stopping it stops its children. */
function start(command: string, args: string[], cwd: string, env: Record<string, string>, ready: RegExp | null) {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let log = "";
  const ready$ = new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      log += chunk;
      if (ready?.test(log)) resolve();
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.on("exit", (code) => reject(new Error(`${command} ${args.join(" ")} exited ${code}:\n${log.slice(-1500)}`)));
    if (!ready) resolve();
    setTimeout(() => reject(new Error(`${command} not ready after 120 s:\n${log.slice(-1500)}`)), 120_000).unref();
  });
  return ready$;
}

function stopAll() {
  for (const child of children) {
    try {
      process.kill(-child.pid!, "SIGINT");
    } catch {
      // already gone
    }
  }
  // `convex dev` can leave its backend listening after a kill: stop whatever still holds the Scenario ports.
  for (const port of [CONVEX_PORT, CONVEX_PORT + 1, NEXT_PORT]) {
    try {
      const pids = execFileSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).split("\n").filter(Boolean);
      for (const pid of pids) process.kill(Number(pid), "SIGTERM");
    } catch {
      // nothing listening
    }
  }
  rmSync(work, { recursive: true, force: true });
}

function scenarioDeploymentUrl(): string {
  const env = readFileSync(path.join(SCENARIO_DIR, ".env.local"), "utf8");
  const url = /^CONVEX_URL=(.+)$/m.exec(env)?.[1]?.trim();
  if (!url || !url.includes(`:${CONVEX_PORT}`)) {
    throw new Error(`scenario/.env.local does not name a deployment on port ${CONVEX_PORT}: refusing to continue.`);
  }
  return url;
}

async function waitFor(what: string, probe: () => Promise<boolean>) {
  for (let i = 0; i < 120; i++) {
    if (await probe().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${what} did not become ready`);
}

/** Connects the runner to the Scenario server, as its own Claude client. */
async function connect() {
  // After the Agent's run the server may have closed a pooled keep-alive socket; the first request on it
  // fails with ECONNRESET. A fresh attempt opens a fresh socket.
  let client = new Client({ name: "scenario-runner", version: "0" });
  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: AUTHORIZATION } }));
      break;
    } catch (error) {
      if (attempt === 3) throw error;
      client = new Client({ name: "scenario-runner", version: "0" });
    }
  }
  return {
    async call(tool: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name: tool, arguments: args });
      const text = (result.content as { text: string }[])[0].text;
      if (result.isError) throw new Error(`${tool} refused: ${text}`);
      return JSON.parse(text);
    },
    close: () => client.close(),
  };
}

// A zip with no entries: importing it with --replace-all empties every table.
const EMPTY_ZIP = path.join(work, "empty.zip");
writeFileSync(EMPTY_ZIP, Buffer.concat([Buffer.from("PK\x05\x06", "latin1"), Buffer.alloc(18)]));

const DEPLOYMENT = { CONVEX_DEPLOYMENT: "anonymous:anonymous-scenario" };

function resetDatabase() {
  execFileSync("npx", ["convex", "import", "--replace-all", "-y", EMPTY_ZIP], { cwd: SCENARIO_DIR, stdio: "pipe", env: { ...process.env, ...DEPLOYMENT } });
}

/** Sets the Scenario deployment to trust the local key, for tokens made for the Scenario server. */
function trustLocalKey() {
  const settings = Object.entries(localSettings(MCP_URL)).map(([name, value]) => `${name}=${value}\n`).join("");
  execFileSync("npx", ["convex", "env", "set", "--force"], { cwd: SCENARIO_DIR, input: settings, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...DEPLOYMENT } });
}

async function runScenario(scenario: Scenario): Promise<string[]> {
  resetDatabase();
  const seeder = await connect();
  for (const { tool, args } of scenario.seed ?? []) await seeder.call(tool, args);
  await seeder.close();
  const since = new Date().toISOString();

  const mcpConfig = path.join(work, "mcp.json");
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { todo: { type: "http", url: MCP_URL, headers: AGENT_AUTHORIZATION } } }));
  // Run claude from an empty directory so no project file of this repo shapes the Agent.
  const agentDir = mkdtempSync(path.join(work, "agent-"));
  let stdout: string;
  try {
    stdout = execFileSync("claude", claudeArgs(scenario, mcpConfig, MODEL), { cwd: agentDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 240_000 });
  } catch (error) {
    return [`claude failed: ${(error as Error).message.slice(0, 500)}`];
  }
  const outcome = parseClaudeOutput(stdout);
  process.stderr.write(`  agent said: ${outcome.result.slice(0, 200).replace(/\s+/g, " ")} (cost $${outcome.costUsd.toFixed(3)})\n`);
  const checker = await connect();
  try {
    const failures = await scenario.check({ call: checker.call, since, outcome });
    if (outcome.isError) failures.push(`claude reported an error: ${outcome.result.slice(0, 300)}`);
    return failures;
  } finally {
    await checker.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const repeatAt = args.indexOf("--repeat");
  const repeat = repeatAt === -1 ? 1 : Number(args.splice(repeatAt, 2)[1]);
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error("--repeat takes a whole number of runs, such as --repeat 3");
  const filter = args[0];
  const scenarios: Scenario[] = [];
  const dir = path.join(SCENARIO_DIR, "scenarios");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts")).sort()) {
    const scenario = (await import(path.join(dir, file))).default as Scenario;
    if (!filter || scenario.name.includes(filter)) scenarios.push(scenario);
  }
  if (scenarios.length === 0) throw new Error("no Scenario matched");

  // Rows left by an earlier run can break a push after a schema change, so start from an empty store.
  // Only the Scenario deployment's data goes; its config (ports, keys) stays.
  const state = path.join(SCENARIO_DIR, ".convex", "local", "default");
  for (const name of ["convex_local_backend.sqlite3", "convex_local_storage"]) rmSync(path.join(state, name), { recursive: true, force: true });

  // The emptied deployment has no settings, and a push fails without them, so they are set before `convex dev` pushes.
  // The CLI starts the deployment to set them; on a checkout's first run there is none yet, and a first push makes it.
  const devArgs = ["convex", "dev", "--tail-logs", "disable", "--local-cloud-port", String(CONVEX_PORT), "--local-site-port", String(CONVEX_PORT + 1)];
  try {
    trustLocalKey();
  } catch {
    try {
      execFileSync("npx", [...devArgs, "--once"], { cwd: SCENARIO_DIR, stdio: "pipe", env: { ...process.env, ...DEPLOYMENT } });
    } catch {
      // the push fails without the settings; the deployment now exists
    }
    trustLocalKey();
  }
  await start("npx", devArgs, SCENARIO_DIR, DEPLOYMENT, /functions ready/i);
  const convexUrl = scenarioDeploymentUrl();
  // The Scenario server gets the Scenario URL and its sign-in settings in the process environment, which beats any
  // .env.local of the owner: it signs in the same local owner, for tokens made for the Scenario server.
  const env = { NEXT_DIST_DIR: ".next-scn", CONVEX_URL: convexUrl, NEXT_PUBLIC_CONVEX_URL: convexUrl, ...localSettings(MCP_URL) };
  await start("npx", ["next", "dev", "-H", "127.0.0.1", "-p", String(NEXT_PORT)], ROOT, env, null);
  await waitFor("the Scenario server", async () => {
    const probe = await connect();
    await probe.close();
    return true;
  });

  const results: { name: string; failures: string[] }[] = [];
  for (const scenario of scenarios) {
    for (let run = 1; run <= repeat; run++) {
      const name = repeat === 1 ? scenario.name : `${scenario.name} (run ${run} of ${repeat})`;
      process.stderr.write(`running ${name}...\n`);
      results.push({ name, failures: await runScenario(scenario).catch((e) => [`runner error: ${e.message}`]) });
    }
  }
  const { text, failed } = summarise(results);
  console.log(text);
  return failed ? 1 : 0;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => (stopAll(), process.exit(130)));
main()
  .catch((e) => (console.error(e instanceof Error ? e.message : e), 1))
  .then((code) => (stopAll(), process.exit(code)));
