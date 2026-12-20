import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// The host holds the secret that lets it receive fills, so it refuses to start
// unless Chrome launched it for our extension. Anyone who could read the secret
// file could skip the host entirely; this check stops them borrowing the host.
export const chromeExecutables = (home) => [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  NodePath.join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
];

export const parentExecutable = (ppid) =>
  NodeChildProcess.execFileSync("/bin/ps", ["-o", "comm=", "-p", String(ppid)], {
    encoding: "utf8",
  }).trim();

const VALUE_FLAGS = new Set(["--socket", "--secret-file", "--allowed-origin"]);

// Chrome appends the caller origin after the wrapper's own flags; flag values never count.
export function callerOriginFrom(args) {
  const positional = args.filter(
    (arg, at) => !VALUE_FLAGS.has(arg) && !VALUE_FLAGS.has(args[at - 1]),
  );
  return positional.find((arg) => arg.startsWith("chrome-extension://"));
}

// Returns a reason to refuse, or null when the launch looks like Chrome's.
export function launchRefusal({ callerOrigin, allowedOrigin, parentPath, home }) {
  if (!allowedOrigin || callerOrigin !== allowedOrigin)
    return "caller is not the Harness extension";
  if (!chromeExecutables(home).includes(parentPath)) return "not launched by Google Chrome";
  return null;
}

export const MIN_SECRET_LENGTH = 32;

// The secret file must be ours alone; a looser mode means someone else may hold it too.
export function readSecret(path, uid = process.getuid()) {
  const stat = NodeFS.statSync(path);
  if (!stat.isFile()) throw new Error("secret is not a file");
  if (stat.uid !== uid || (stat.mode & 0o077) !== 0)
    throw new Error("secret file is not 0600 and ours");
  const secret = NodeFS.readFileSync(path, "utf8").trim();
  if (secret.length < MIN_SECRET_LENGTH) throw new Error("secret is too short");
  return secret;
}
