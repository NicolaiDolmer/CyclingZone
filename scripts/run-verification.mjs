import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const lock = fileURLToPath(new URL("./verify-lock.ps1", import.meta.url));

export function needsVerifyLock(env = process.env) {
  return process.platform === "win32"
    && !/^(?:true|1)$/i.test(env.CI ?? "")
    && !/^off$/i.test(env.VERIFY_LOCK ?? "")
    && !env.CZ_VERIFY_LOCK_HELD_SLOT;
}

export function runVerification(executable, args, { cwd, label, lockRequired = needsVerifyLock() } = {}) {
  const operation = lockRequired
    ? ["pwsh", "-NoProfile", "-File", lock, "-Automatic", "-Label", label, "--", executable, ...args]
    : [executable, ...args];
  const [command, ...argv] = operation;
  const result = spawnSync(command, argv, { stdio: "inherit", cwd });
  if (result.error) {
    console.error(`verify: ${result.error.message}`);
  }
  return result.status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  const label = process.env.npm_lifecycle_event ?? "node verification";
  if (command === "node") {
    process.exitCode = runVerification(process.execPath, args, { label });
  } else if (command === "npm-script" && process.env.npm_execpath && args.length) {
    process.exitCode = runVerification(
      process.execPath, [process.env.npm_execpath, "--silent", "run", args[0], "--", ...args.slice(1)], { label }
    );
  } else {
    console.error("Usage: node scripts/run-verification.mjs node <args> | npm-script <script> <args>");
    process.exitCode = 2;
  }
}
