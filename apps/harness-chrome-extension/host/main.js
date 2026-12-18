import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { callerOriginFrom, launchRefusal, parentExecutable, readSecret } from "./launch.js";
import { runHost } from "./relay.js";

// Chrome starts this through the wrapper the installer writes and appends the
// caller origin (`chrome-extension://<id>/`).
const flag = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? fallback : process.argv[at + 1];
};
const home = NodeOS.homedir();
const log = (line) => process.stderr.write(`[harness-credentials-host] ${line}\n`);

const refusal = launchRefusal({
  callerOrigin: callerOriginFrom(process.argv.slice(2)),
  allowedOrigin: flag("--allowed-origin"),
  parentPath: parentExecutable(process.ppid),
  home,
});
if (refusal) {
  log(`refusing to start: ${refusal}`);
  process.exit(1);
}

let secret;
try {
  secret = readSecret(
    flag(
      "--secret-file",
      NodePath.join(
        home,
        "Library",
        "Application Support",
        "Harness",
        "native-host",
        "host.secret",
      ),
    ),
  );
} catch (error) {
  log(`refusing to start: ${error.message}`);
  process.exit(1);
}

await runHost({
  input: process.stdin,
  output: process.stdout,
  socketPath: flag("--socket", NodePath.join(home, ".harness", "run", "credentials.sock")),
  secret,
  log,
});
process.exit(0);
