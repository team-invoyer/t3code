import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { runHost } from "./relay.js";

// Chrome starts this through the wrapper the installer writes and appends the
// caller origin (`chrome-extension://<id>/`); allowed_origins already pins it.
const socketFlag = process.argv.indexOf("--socket");
const socketPath =
  socketFlag === -1
    ? NodePath.join(NodeOS.homedir(), ".harness", "run", "credentials.sock")
    : process.argv[socketFlag + 1];

await runHost({
  input: process.stdin,
  output: process.stdout,
  socketPath,
  log: (line) => process.stderr.write(`[harness-credentials-host] ${line}\n`),
});
process.exit(0);
