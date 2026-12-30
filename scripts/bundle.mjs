import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
execFileSync("node", ["scripts/agent-contract.mjs", "--check"], { cwd: root, stdio: "inherit" });
execFileSync(
  "cargo",
  [
    "build",
    "--locked",
    "--release",
    "--bin",
    "inknb",
    "--jobs",
    "4",
    "--manifest-path",
    "Cargo.toml",
    "--package",
    "inknb",
  ],
  { cwd: root, stdio: "inherit" },
);
execFileSync(
  path.join(root, "node_modules/.bin/tauri"),
  ["build", "--bundles", "app", "--no-sign"],
  { cwd: root, stdio: "inherit" },
);
const bundle = path.join(
  root,
  "src-tauri/target/release/bundle/macos/ink and butter.app",
);
const command = path.join(bundle, "Contents/MacOS/inknb");
copyFileSync(path.join(root, "src-tauri/target/release/inknb"), command);
execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", command], {
  stdio: "inherit",
});
execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", bundle], {
  stdio: "inherit",
});
execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle], {
  stdio: "inherit",
});
process.stdout.write(`${bundle}\n`);

if (!process.argv.includes("--no-install")) {
  const installed = "/Applications/ink and butter.app";
  const incoming = "/Applications/.ink and butter.incoming.app";
  const previous = "/Applications/.ink and butter.previous.app";
  if (existsSync(previous) && !existsSync(installed))
    renameSync(previous, installed);
  rmSync(incoming, { recursive: true, force: true });
  rmSync(previous, { recursive: true, force: true });
  execFileSync("/usr/bin/ditto", [bundle, incoming], { stdio: "inherit" });
  execFileSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", incoming],
    { stdio: "inherit" },
  );
  if (existsSync(installed)) renameSync(installed, previous);
  try {
    renameSync(incoming, installed);
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, installed);
    throw error;
  }
  rmSync(previous, { recursive: true, force: true });
  const processes = execFileSync("/bin/ps", ["-ax", "-o", "comm="], {
    encoding: "utf8",
  });
  process.stdout.write(`Installed ${installed}\n`);
  if (
    processes
      .split("\n")
      .includes(`${installed}/Contents/MacOS/inknb-desktop`)
  )
    process.stdout.write(
      "The previous version is still running. Quit and reopen ink and butter to use this build.\n",
    );
}
