#!/usr/bin/env node
import { Command } from "commander";
import { cmdCreate } from "./commands/create.js";
import { runCommand } from "./commands/run.js";
import { cmdRebuild } from "./commands/rebuild.js";
import { listCommand } from "./commands/list.js";
import { stopCommand } from "./commands/stop.js";
import { logsCommand } from "./commands/logs.js";
import { startCommand } from "./commands/start.js";

function fail(e: Error): never {
  console.error("gemmapod:", e.message);
  process.exit(1);
}

const program = new Command();
program
  .name("gemmapod")
  .description("Create, build, run, and manage signed GemmaPod AI agent capsules.");

program
  .command("create")
  .description("Interactively create a new pod — guided wizard builds pod.toml, owner.key, and agent.html.")
  .option("--dir <path>", "output directory (default: ./<pod-slug>)")
  .action((opts: { dir?: string }) => cmdCreate(opts).catch(fail));

program
  .command("run <dir-or-toml>")
  .description("Start a pod — attaches to a running supervisor or spawns one in the foreground.")
  .action((arg: string) => runCommand({ podPathOrToml: arg }).catch(fail));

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
  .description("Stop a pod, or (with no arg) shut down the supervisor.")
  .action((pod?: string) => stopCommand(pod));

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
  .description("Start the supervisor (with no pods).")
  .action((opts: { detach?: boolean; resume?: boolean; headless?: boolean; uiDir?: string }) =>
    startCommand(opts),
  );

program.parseAsync();
