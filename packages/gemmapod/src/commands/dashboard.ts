import { spawn } from "node:child_process";
import { platform } from "node:os";
import { findLiveHost } from "../lib/discovery.js";

function openUrl(url: string): void {
  // Cross-platform: macOS open, Linux xdg-open, Windows start (shell built-in)
  const plat = platform();
  const child =
    plat === "win32"
      ? spawn("cmd", ["/c", "start", url], { stdio: "inherit", detached: true })
      : spawn(plat === "darwin" ? "open" : "xdg-open", [url], { stdio: "inherit", detached: true });
  child.on("error", () => {
    // Fallback: just print the URL so the user can open it manually
    console.log(`Or visit manually: ${url}`);
  });
}

export async function dashboardCommand(): Promise<void> {
  const rec = await findLiveHost();
  if (!rec) {
    console.error("No GemmaPod host is currently running.");
    console.error("Start one with:  gemmapod start");
    process.exit(1);
  }

  const url = `http://127.0.0.1:${rec.port}`;
  console.log(`Opening dashboard at ${url} …`);
  openUrl(url);
}
