// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("never passes T3 Connect's Clerk or relay config to a build", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_root\nT3CODE_RELAY_URL=https://root.example.test\nT3CODE_MOBILE_OTLP_TRACES_URL=https://root.example.test/otlp\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "T3CODE_MOBILE_OTLP_TRACES_URL=https://local.example.test/otlp\n",
    );

    const env = loadRepoEnv({
      baseEnv: { VITE_CLERK_PUBLISHABLE_KEY: "pk_ci", VITE_T3CODE_RELAY_URL: "https://ci.test" },
      repoRoot,
    });
    expect(env).not.toHaveProperty("T3CODE_CLERK_PUBLISHABLE_KEY");
    expect(env).not.toHaveProperty("VITE_CLERK_PUBLISHABLE_KEY");
    expect(env).not.toHaveProperty("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY");
    expect(env).not.toHaveProperty("T3CODE_RELAY_URL");
    expect(env).not.toHaveProperty("VITE_T3CODE_RELAY_URL");
    expect(env.EXPO_PUBLIC_OTLP_TRACES_URL).toBe("https://local.example.test/otlp");
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
