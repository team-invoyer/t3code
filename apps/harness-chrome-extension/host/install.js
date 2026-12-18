import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Owner-run: `node apps/harness-chrome-extension/host/install.js [--harness-home <dir>] [--dry-run]`.
// Writes the native messaging host manifest Chrome reads plus the wrapper it launches.
export const HOST_NAME = "com.invoyer.harness.credentials";

const packageDir = NodePath.resolve(import.meta.dirname, "..");

export function extensionIdFromKey(base64Key) {
  const hex = NodeCrypto.createHash("sha256")
    .update(Buffer.from(base64Key, "base64"))
    .digest("hex");
  return Array.from(hex.slice(0, 32), (digit) =>
    String.fromCharCode(97 + Number.parseInt(digit, 16)),
  ).join("");
}

const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

export function planInstall({ home, harnessHome, nodePath }) {
  const manifest = JSON.parse(
    NodeFS.readFileSync(NodePath.join(packageDir, "extension", "manifest.json"), "utf8"),
  );
  const extensionId = extensionIdFromKey(manifest.key);
  const support = NodePath.join(home, "Library", "Application Support");
  const wrapperPath = NodePath.join(support, "Harness", "native-host", "harness-credentials-host");
  const mainPath = NodePath.join(packageDir, "host", "main.js");
  const socketPath = NodePath.join(harnessHome, "run", "credentials.sock");
  const hostManifest = {
    name: HOST_NAME,
    description: "Harness credentials bridge",
    path: wrapperPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`],
  };
  return {
    extensionId,
    files: [
      {
        path: wrapperPath,
        content: `#!/bin/sh\nexec ${quote(nodePath)} ${quote(mainPath)} --socket ${quote(socketPath)} "$@"\n`,
        mode: 0o700,
      },
      {
        path: NodePath.join(
          support,
          "Google",
          "Chrome",
          "NativeMessagingHosts",
          `${HOST_NAME}.json`,
        ),
        content: `${JSON.stringify(hostManifest, null, 2)}\n`,
        mode: 0o644,
      },
    ],
  };
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const homeFlag = args.indexOf("--harness-home");
  const plan = planInstall({
    home: NodeOS.homedir(),
    harnessHome:
      homeFlag === -1
        ? NodePath.join(NodeOS.homedir(), ".harness")
        : NodePath.resolve(args[homeFlag + 1]),
    nodePath: process.execPath,
  });
  for (const file of plan.files) {
    if (args.includes("--dry-run")) {
      process.stdout.write(`--- ${file.path}\n${file.content}\n`);
      continue;
    }
    NodeFS.mkdirSync(NodePath.dirname(file.path), { recursive: true });
    NodeFS.writeFileSync(file.path, file.content, { mode: file.mode });
    NodeFS.chmodSync(file.path, file.mode);
    process.stdout.write(`wrote ${file.path}\n`);
  }
  process.stdout.write(
    `extension id: ${plan.extensionId}\nload unpacked: ${NodePath.join(packageDir, "extension")}\n`,
  );
}
