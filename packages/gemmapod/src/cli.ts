#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { cmdCreate } from "./commands/create.js";
import { runCommand } from "./commands/run.js";
import { cmdRebuild } from "./commands/rebuild.js";
import { listCommand } from "./commands/list.js";
import { stopCommand } from "./commands/stop.js";
import { logsCommand } from "./commands/logs.js";
import { startCommand } from "./commands/start.js";
import { statusCommand } from "./commands/status.js";
import { dashboardCommand } from "./commands/dashboard.js";
import { linkCommand, unlinkCommand } from "./commands/link.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, "../package.json"), "utf8"));

function fail(e: Error): never {
  console.error("gemmapod:", e.message);
  process.exit(1);
}

const program = new Command();
program
  .name("gemmapod")
  .version(pkg.version, "-v, --version", "Output the current version")
  .description(
    "Create, build, run, and manage signed GemmaPod AI agent capsules. " +
    "Start the Host with `start`, attach pods with `run`, " +
    "stop everything with `stop` (no args) or `kill`.",
  );

program
  .command("create")
  .description("Interactively create a new pod — guided wizard builds pod.toml, owner.key, and agent.html.")
  .option("--dir <path>", "output directory (default: ./<pod-slug>)")
  .action((opts: { dir?: string }) => cmdCreate(opts).catch(fail));

program
  .command("run [name-or-path]")
  .description(
    "Run a saved agent by name, or add a pod to the running host (starts one if none is running). No args = interactive picker.",
  )
  .option("--port <n>", "host port to use when starting a new one", (v) => parseInt(v, 10))
  .option("--once", "fail fast if signaling doesn't connect within 10s (CI mode)")
  .option("--model <name>", "Model to use (default: from pod.toml or gemma4:e4b)")
  .option("--provider-url <url>", "OpenAI-compatible provider URL")
  .option("--api-key <key>", "API key for the provider")
  .option("-d, --detach", "Run the host and pod in the background (detached)")
  .action((arg?: string, opts?: { port?: number; once?: boolean; model?: string; providerUrl?: string; apiKey?: string; detach?: boolean }) =>
    runCommand({ podPathOrToml: arg, port: opts?.port, once: opts?.once, model: opts?.model, providerUrl: opts?.providerUrl, apiKey: opts?.apiKey, detach: opts?.detach }).catch(fail),
  );

program
  .command("rebuild [name-or-path]")
  .description("Re-sign and rebuild agent.html after editing pod.toml. Accepts saved agent name or direct path.")
  .option("--out <path>", "override output .html path")
  .action((arg?: string, opts?: { out?: string }) => cmdRebuild(arg ?? ".", opts ?? {}).catch(fail));

program
  .command("list")
  .alias("ls")
  .description("List all saved agents from your library.")
  .action(listCommand);

program
  .command("link <dir>")
  .description("Register an existing pod directory into your saved agent library.")
  .action((dir: string) => linkCommand(dir).catch(fail));

program
  .command("unlink <name>")
  .description("Remove an agent from your saved library (keeps files on disk).")
  .action((name: string) => unlinkCommand(name).catch(fail));

program
  .command("stop [pod]")
  .description(
    "Stop one pod by id, or — with no args — shut down the whole host.",
  )
  .action((pod?: string) => stopCommand(pod));

program
  .command("kill")
  .description("Shut down the running host (alias for `stop` with no args).")
  .action(() => stopCommand());

program
  .command("logs <pod>")
  .option("-f, --follow", "Stream events as they arrive")
  .description("Print recent pod-scoped events. Accepts saved agent name or pod ID.")
  .action((pod: string, opts: { follow?: boolean }) =>
    logsCommand({ podId: pod, follow: opts.follow }),
  );

program
  .command("start")
  .option("--detach", "Run the host in the background")
  .option("--resume", "Resume pods from ~/.gemmapod/state.json")
  .option("--headless", "Do not serve a dashboard UI")
  .option("--empty", "Start without prompting for an agent to run")
  .option("--ui-dir <path>", "Serve a custom dashboard from this directory")
  .option("--port <n>", "Host port (default tries 57447..57456)", (v) => parseInt(v, 10))
  .option("--provider-url <url>", "OpenAI-compatible provider URL")
  .option("--api-key <key>", "API key for the provider")
  .description("Start the Host and pick an agent to run (or use --empty to start bare).")
  .action((opts: { detach?: boolean; resume?: boolean; headless?: boolean; empty?: boolean; uiDir?: string; port?: number; providerUrl?: string; apiKey?: string }) =>
    startCommand(opts),
  );

program
  .command("dashboard")
  .alias("dash")
  .description("Open the local dashboard in your browser.")
  .action(() => dashboardCommand().catch(fail));

program
  .command("status")
  .description("Probe host, provider, and signaling broker; print a runtime status table.")
  .action(() => statusCommand().catch(fail));

program.parseAsync();
