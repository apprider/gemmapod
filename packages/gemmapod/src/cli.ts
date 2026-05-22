#!/usr/bin/env node
import { Command } from "commander";
import { cmdCreate } from "./commands/create.js";
import { runCommand } from "./commands/run.js";
import { cmdRebuild } from "./commands/rebuild.js";
import { listCommand } from "./commands/list.js";
import { stopCommand } from "./commands/stop.js";
import { logsCommand } from "./commands/logs.js";
import { startCommand } from "./commands/start.js";
import { statusCommand } from "./commands/status.js";

function fail(e: Error): never {
  console.error("gemmapod:", e.message);
  process.exit(1);
}

const program = new Command();
program
  .name("gemmapod")
  .description(
    "Create, build, run, and manage signed GemmaPod AI agent capsules. " +
    "Start the supervisor with `start`, attach pods with `run`, " +
    "stop everything with `stop` (no args) or `kill`.",
  );

program
  .command("create")
  .description("Interactively create a new pod — guided wizard builds pod.toml, owner.key, and agent.html.")
  .option("--dir <path>", "output directory (default: ./<pod-slug>)")
  .action((opts: { dir?: string }) => cmdCreate(opts).catch(fail));

program
  .command("run <dir-or-toml>")
  .description(
    "Add a pod to the running supervisor (starts one in the foreground if none is running).",
  )
  .option("--port <n>", "supervisor port to use when starting a new one", (v) => parseInt(v, 10))
  .option("--once", "fail fast if signaling doesn't connect within 10s (CI mode)")
  .option("--model <name>", "Ollama model override (skips the interactive picker)")
  .action((arg: string, opts: { port?: number; once?: boolean; model?: string }) =>
    runCommand({ podPathOrToml: arg, port: opts.port, once: opts.once, model: opts.model }).catch(fail),
  );

program
  .command("rebuild <dir-or-toml>")
  .description("Re-sign and rebuild agent.html after editing pod.toml.")
  .option("--out <path>", "override output .html path")
  .action((arg: string, opts: { out?: string }) => cmdRebuild(arg, opts).catch(fail));

program
  .command("list")
  .alias("ls")
  .description("List pods registered with the running supervisor.")
  .action(listCommand);

program
  .command("stop [pod]")
  .description(
    "Stop one pod by id, or — with no args — shut down the whole supervisor.",
  )
  .action((pod?: string) => stopCommand(pod));

program
  .command("kill")
  .description("Shut down the running supervisor (alias for `stop` with no args).")
  .action(() => stopCommand());

program
  .command("logs <pod>")
  .option("-f, --follow", "Stream events as they arrive")
  .description("Print recent pod-scoped events.")
  .action((pod: string, opts: { follow?: boolean }) =>
    logsCommand({ podId: pod, follow: opts.follow }),
  );

program
  .command("start")
  .option("--detach", "Run the supervisor in the background")
  .option("--resume", "Resume pods from ~/.gemmapod/state.json")
  .option("--headless", "Do not serve a dashboard UI")
  .option("--ui-dir <path>", "Serve a custom dashboard from this directory")
  .option("--port <n>", "Supervisor port (default tries 57447..57456)", (v) => parseInt(v, 10))
  .description("Start the supervisor (with no pods).")
  .action((opts: { detach?: boolean; resume?: boolean; headless?: boolean; uiDir?: string; port?: number }) =>
    startCommand(opts),
  );

program
  .command("status")
  .description("Probe supervisor, Ollama, and signaling broker; print a runtime status table.")
  .action(() => statusCommand().catch(fail));

program.parseAsync();
