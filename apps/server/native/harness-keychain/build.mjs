#!/usr/bin/env node
// Builds the Harness Keychain helper and, with --identity, signs it for the team in
// apps/server/src/harness/accounts/keychainSigning.ts.
//
//   node apps/server/native/harness-keychain/build.mjs [--out <file>] [--identity "<signing identity>"]
//
// Without --identity the binary is unsigned: the server keeps the Keychain lock off for it.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  KEYCHAIN_SIGNING,
  SERVER_SOCKET,
  callerRequirement,
  helperRequirement,
  isTeamConfigured,
} from "../../src/harness/accounts/keychainSigning.ts";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const flag = (name) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};
const out = NodePath.resolve(flag("--out") ?? NodePath.join(here, "build", "harness-keychain"));
const identity = flag("--identity");

if (identity !== undefined && !isTeamConfigured(KEYCHAIN_SIGNING)) {
  console.error("Set the team id in keychainSigning.ts before signing.");
  process.exit(1);
}

const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "harness-keychain-"));
try {
  // JSON string literals are valid Swift string literals for this ASCII text.
  NodeFS.writeFileSync(
    NodePath.join(work, "Config.swift"),
    `let parentRequirement = ${JSON.stringify(callerRequirement(KEYCHAIN_SIGNING))}\n` +
      `let serverSocket = ${JSON.stringify(SERVER_SOCKET)}\n`,
  );
  NodeFS.mkdirSync(NodePath.dirname(out), { recursive: true });
  NodeChildProcess.execFileSync(
    "/usr/bin/swiftc",
    [
      "-O",
      "-o",
      out,
      NodePath.join(here, "main.swift"),
      NodePath.join(here, "SocketCheck.swift"),
      NodePath.join(work, "Config.swift"),
    ],
    { stdio: "inherit" },
  );
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}

if (identity !== undefined) {
  NodeChildProcess.execFileSync(
    "/usr/bin/codesign",
    [
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--identifier",
      KEYCHAIN_SIGNING.helperIdentifier,
      "--sign",
      identity,
      out,
    ],
    { stdio: "inherit" },
  );
  NodeChildProcess.execFileSync(
    "/usr/bin/codesign",
    ["--verify", "--strict", `-R=${helperRequirement(KEYCHAIN_SIGNING)}`, out],
    { stdio: "inherit" },
  );
}
console.log(out);
