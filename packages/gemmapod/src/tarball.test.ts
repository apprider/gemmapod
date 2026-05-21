import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "../../..");
const ORIGIN_PKG = join(REPO_ROOT, "packages/origin");

test("packed @gemmapod/origin tarball ships dashboard/static files", { timeout: 120000 }, () => {
  const cwd = mkdtempSync(join(tmpdir(), "gemmapod-tarball-"));
  const packDir = mkdtempSync(join(tmpdir(), "origin-pack-"));
  try {
    // Build origin first (compiles TS + copies static assets).
    execSync("pnpm build", { cwd: ORIGIN_PKG, stdio: "inherit" });
    // Pack from within the origin package dir; pnpm --filter + pack --pack-destination
    // is not supported in pnpm 9. Running from the package dir works correctly.
    execSync(`pnpm pack --pack-destination ${packDir}`, { cwd: ORIGIN_PKG, stdio: "inherit" });
    const tgz = readdirSync(packDir).find(f => f.endsWith(".tgz"));
    assert.ok(tgz, "no .tgz produced by pnpm pack");

    execSync("npm init -y", { cwd, stdio: "ignore" });
    execSync(`npm install ${join(packDir, tgz!)}`, { cwd, stdio: "inherit" });

    const indexHtml = join(cwd, "node_modules/@gemmapod/origin/dist/dashboard/static/index.html");
    assert.ok(existsSync(indexHtml),
      `dashboard static missing from installed tarball at ${indexHtml}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    rmSync(packDir, { recursive: true, force: true });
  }
});
