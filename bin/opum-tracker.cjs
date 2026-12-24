#!/usr/bin/env node
"use strict";

// The published start file for @opum-ai/tracker. It is plain CommonJS that
// runs on Node 18+, finds a suitable Bun without a shell, and starts the
// TypeScript program under Bun. It never runs package lifecycle scripts.

const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MINIMUM_BUN = "1.3.14";
const VERSION_TIMEOUT_MS = 10000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

const MISSING_MESSAGE =
  "opum-tracker: Opum Tracker needs Bun 1.3.14 or newer, and Bun was not found. Install it from https://bun.sh, then run this command again.";

function tooOldMessage(version) {
  return `opum-tracker: Opum Tracker needs Bun 1.3.14 or newer; found ${version}. Update it with "bun upgrade", then run this command again.`;
}

function parseBunVersion(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      trimmed,
    );
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? "" : match[4],
    raw: trimmed,
  };
}

function isSupportedBunVersion(version) {
  const parsed =
    typeof version === "string" ? parseBunVersion(version) : version;
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    typeof parsed.major !== "number" ||
    typeof parsed.minor !== "number" ||
    typeof parsed.patch !== "number"
  )
    return false;
  if (parsed.major !== 1) return parsed.major > 1;
  if (parsed.minor !== 3) return parsed.minor > 3;
  if (parsed.patch !== 14) return parsed.patch > 14;
  return parsed.prerelease === "";
}

function envValue(env, name, platform) {
  if (env === null || typeof env !== "object") return undefined;
  if (platform !== "win32") return env[name];
  const wanted = name.toLowerCase();
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === wanted) {
      const value = env[key];
      return typeof value === "string" ? value : undefined;
    }
  }
  return undefined;
}

function defaultExists(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

// Pure search for Bun executables. On Windows only bun.exe is started: the
// npm bun.cmd/bun shims are resolved to the real package binary beside them,
// and a .cmd or .bat is never returned.
function findBunCandidates(
  platform = process.platform,
  env = process.env,
  exists = defaultExists,
) {
  const isWindows = platform === "win32";
  const pathApi = isWindows ? path.win32 : path.posix;
  const delimiter = isWindows ? ";" : ":";
  const check = typeof exists === "function" ? exists : defaultExists;
  const candidates = [];
  const seen = new Set();
  const add = (candidate) => {
    if (
      candidate === "" ||
      !pathApi.isAbsolute(candidate) ||
      seen.has(candidate)
    )
      return;
    seen.add(candidate);
    candidates.push(candidate);
  };

  const pathValue = envValue(env, "PATH", platform);
  if (typeof pathValue === "string") {
    for (const entry of pathValue.split(delimiter)) {
      if (entry === "" || !pathApi.isAbsolute(entry)) continue;
      if (isWindows) {
        const direct = pathApi.join(entry, "bun.exe");
        if (check(direct)) {
          add(direct);
          continue;
        }
        const shim =
          check(pathApi.join(entry, "bun.cmd")) ||
          check(pathApi.join(entry, "bun"));
        if (shim) {
          const real = pathApi.join(
            entry,
            "node_modules",
            "bun",
            "bin",
            "bun.exe",
          );
          if (check(real)) add(real);
        }
      } else {
        const candidate = pathApi.join(entry, "bun");
        if (check(candidate)) add(candidate);
      }
    }
  }

  // Bun's own install places come last: a Bun on PATH may be too old.
  const bunInstall = envValue(env, "BUN_INSTALL", platform);
  if (typeof bunInstall === "string" && pathApi.isAbsolute(bunInstall)) {
    const candidate = isWindows
      ? pathApi.join(bunInstall, "bin", "bun.exe")
      : pathApi.join(bunInstall, "bin", "bun");
    if (check(candidate)) add(candidate);
  }
  const home = isWindows
    ? envValue(env, "USERPROFILE", platform) ||
      envValue(env, "HOME", platform)
    : envValue(env, "HOME", platform);
  if (typeof home === "string" && pathApi.isAbsolute(home)) {
    const candidate = isWindows
      ? pathApi.join(home, ".bun", "bin", "bun.exe")
      : pathApi.join(home, ".bun", "bin", "bun");
    if (check(candidate)) add(candidate);
  }

  return candidates;
}

function readBunVersion(bunPath) {
  let result;
  try {
    result = spawnSync(bunPath, ["--version"], {
      encoding: "utf8",
      timeout: VERSION_TIMEOUT_MS,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
  if (result.error || result.status !== 0) return null;
  const output =
    typeof result.stdout === "string" ? result.stdout.trim() : "";
  return parseBunVersion(output);
}

function writeRefusal(line) {
  fs.writeSync(2, `${line}\n`);
  process.exit(6);
}

function runWithBun(bunPath) {
  const entry = path.resolve(__dirname, "opum-tracker.ts");
  const emptyConfig = path.resolve(__dirname, "empty-bunfig.toml");
  const args = [
    "--no-env-file",
    `--config=${emptyConfig}`,
    entry,
    ...process.argv.slice(2),
  ];

  let child;
  try {
    child = spawn(bunPath, args, {
      stdio: "inherit",
      // Never detached: the child stays in the terminal's own process group, so
      // Ctrl+C, Ctrl+Z and closing the window reach it as they reach any program.
      windowsHide: false,
    });
  } catch {
    writeRefusal(MISSING_MESSAGE);
    return;
  }

  let settled = false;
  const forwarded = new Set();
  const handlers = new Map();

  const removeHandlers = () => {
    for (const [signal, handler] of handlers)
      process.removeListener(signal, handler);
    handlers.clear();
  };

  const sendSignal = (signal) => {
    if (settled) return;
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32" && signal === "SIGINT") return;
    try {
      child.kill(signal);
    } catch {
      // The child may have ended between the check and the signal.
    }
  };

  const forward = (signal) => {
    if (settled || forwarded.has(signal)) return;
    forwarded.add(signal);
    sendSignal(signal);
  };

  for (const signal of SIGNALS) {
    const handler = () => forward(signal);
    try {
      process.on(signal, handler);
      handlers.set(signal, handler);
    } catch {
      // A signal the platform does not support is simply not handled.
    }
  }

  child.on("error", () => {
    if (settled) return;
    settled = true;
    removeHandlers();
    writeRefusal(MISSING_MESSAGE);
  });

  child.on("exit", (code, signal) => {
    if (settled) return;
    settled = true;
    removeHandlers();
    if (signal !== null) {
      if (process.platform === "win32") {
        process.exit(1);
        return;
      }
      try {
        // Kept if the signal does not end this process.
        process.exitCode = 1;
        process.kill(process.pid, signal);
      } catch {
        process.exit(1);
      }
      return;
    }
    process.exit(code === null ? 1 : code);
  });
}

function main() {
  const candidates = findBunCandidates(process.platform, process.env);
  let older = null;
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    const parsed = readBunVersion(candidate);
    if (parsed === null) continue;
    if (isSupportedBunVersion(parsed)) {
      runWithBun(candidate);
      return;
    }
    if (older === null) older = parsed;
  }
  if (older !== null) writeRefusal(tooOldMessage(older.raw));
  else writeRefusal(MISSING_MESSAGE);
}

module.exports = {
  MINIMUM_BUN,
  MISSING_MESSAGE,
  findBunCandidates,
  isSupportedBunVersion,
  parseBunVersion,
  tooOldMessage,
};

// `module.parent` is undefined, not null, when Node loads the entry through its
// ESM loader (NODE_OPTIONS=--import). Doing nothing there would look like success.
if (process.mainModule === module) main();
