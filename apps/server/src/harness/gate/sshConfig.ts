// oxlint-disable effecttsgo/node-builtin-import -- a 1:1 port of Harness's synchronous SSH config reader; it runs once per gated command.
// Port of Harness `gate/ssh_config.rs`. A host allowance stands on the owner's SSH configuration:
// when the files that decide what a host name means change, the allowance is not honoured any more.
// A configuration that can change what a name means without a file changing is never allowed.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const MAX_DEPTH = 4;
const MAX_FILES = 64;
// settings that run a program or send the connection through another host
const RUNNING = ["proxycommand", "proxyjump", "localcommand", "knownhostscommand"];

interface Walk {
  readonly files: Array<readonly [string, Buffer | null]>;
  problem: string | undefined;
}

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

function walk(user: string, system: string): Walk {
  const found: Walk = { files: [], problem: undefined };
  collect(NodePath.join(user, "config"), user, 0, found);
  collect(NodePath.join(system, "ssh_config"), system, 0, found);
  try {
    const names = NodeFS.readdirSync(NodePath.join(system, "ssh_config.d")).toSorted();
    for (const name of names)
      collect(NodePath.join(system, "ssh_config.d", name), system, 0, found);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      found.problem ??= `the system-wide folder ssh_config.d cannot be read (${errorCode(error)})`;
    }
  }
  return found;
}

/** A fingerprint of every file of the configuration: their paths and their contents. */
export function stamp(user: string, system: string): string {
  const hash = NodeCrypto.createHash("sha256");
  for (const [file, body] of walk(user, system).files) {
    hash.update(`${file.length}:${file}`);
    hash.update(body === null ? "-" : `${body.length}:`);
    if (body !== null) hash.update(body);
  }
  return hash.digest("hex");
}

function collect(file: string, dir: string, depth: number, found: Walk): void {
  if (depth > MAX_DEPTH || found.files.length >= MAX_FILES) {
    found.problem ??= "it includes more files than the app reads";
    return;
  }
  if (found.files.some(([known]) => known === file)) return;
  let body: Buffer | null = null;
  try {
    body = NodeFS.readFileSync(file);
  } catch (error) {
    if (errorCode(error) !== "ENOENT")
      found.problem ??= `${file} cannot be read (${errorCode(error)})`;
  }
  found.files.push([file, body]);
  for (const raw of (body?.toString("utf8") ?? "").split("\n")) {
    const line = raw.trim();
    if (line.slice(0, 7).toLowerCase() !== "include") continue;
    const rest = line.slice(7);
    if (!/^[\s=]/.test(rest)) continue;
    for (const part of rest
      .replace(/^[\s=]+/, "")
      .split(/\s+/)
      .filter(Boolean)) {
      const pattern = part.replace(/^"+|(?<!")"+$/g, "");
      if (/[$%[{]/.test(pattern)) {
        found.problem ??= `an Include (${pattern}) that the app cannot resolve`;
        continue;
      }
      try {
        for (const included of expand(pattern, dir)) collect(included, dir, depth + 1, found);
      } catch (error) {
        found.problem ??= `the folder of the Include ${pattern} cannot be read (${errorCode(error)})`;
      }
    }
  }
}

/** Whether the owner's own configuration names this host, as a `Host` of its own or as an address. */
export function names(user: string, host: string): boolean {
  const found: Walk = { files: [], problem: undefined };
  collect(NodePath.join(user, "config"), user, 0, found);
  const lines = found.files.flatMap(([, body]) => (body?.toString("utf8") ?? "").split("\n"));
  return lines.some((line) => {
    const [, value = ""] = /^\s*(?:host|hostname)(?:\s+|\s*=\s*)(.+)$/i.exec(line) ?? [];
    return value.toLowerCase().replaceAll('"', " ").split(/\s+/).includes(host.toLowerCase());
  });
}

/** Why "allow this host for the session" is not offered for `host`, or undefined when its name can be trusted. */
export function refusal(user: string, system: string, host: string): string | undefined {
  const walked = walk(user, system);
  if (walked.problem !== undefined)
    return `The SSH configuration is not fully readable by the app: ${walked.problem}.`;
  const name = host.toLowerCase();
  for (const [file, body] of walked.files) {
    // outside a `Host` block a setting is in force for every host; a `Match` is taken to cover this host too
    let applies = true;
    for (const raw of (body?.toString("utf8") ?? "").split("\n")) {
      const line = raw.trim();
      const at = line.search(/[\s=]/);
      const key = (at < 0 ? line : line.slice(0, at)).toLowerCase();
      const value = (at < 0 ? "" : line.slice(at)).replace(/^[\s=]+/, "").trim();
      if (key === "match") {
        applies = true;
        if (value.toLowerCase().split(/\s+/).includes("exec")) {
          return `${file} has a Match exec, which runs a program to decide what a host name means.`;
        }
      } else if (key === "host") {
        applies = hostMatches(value, name);
      } else if (
        applies &&
        RUNNING.includes(key) &&
        value !== "" &&
        value.toLowerCase() !== "none"
      ) {
        return `${file} sets ${key} for this host, which can send the connection elsewhere or run a program.`;
      }
    }
  }
  return undefined;
}

function hostMatches(patterns: string, host: string): boolean {
  let positive = false;
  let negative = false;
  for (const pattern of patterns.split(/\s+/).filter(Boolean)) {
    if (pattern.startsWith("!")) negative ||= wildcard(pattern.slice(1).toLowerCase(), host);
    else positive ||= wildcard(pattern.toLowerCase(), host);
  }
  return positive && !negative;
}

function expand(pattern: string, dir: string): Array<string> {
  const path = pattern.startsWith("~/")
    ? NodePath.join(NodeOS.homedir(), pattern.slice(2))
    : NodePath.isAbsolute(pattern)
      ? pattern
      : NodePath.join(dir, pattern);
  const name = NodePath.basename(path);
  if (!/[*?]/.test(name)) return [path];
  let names: Array<string>;
  try {
    names = NodeFS.readdirSync(NodePath.dirname(path));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  return names
    .filter((entry) => wildcard(name, entry))
    .map((entry) => NodePath.join(NodePath.dirname(path), entry))
    .toSorted();
}

function wildcard(pattern: string, text: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "s").test(text);
}
