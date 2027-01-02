import { describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { manualServerUpdateCommand, resolveVersionMismatch } from "./versionSkew";

const MISMATCH_HINT =
  "Version mismatch. Try syncing the client and server to the same Resolver version.";

/** The client's version until the end of the test. */
function clientIs(version: string): Disposable {
  const before = branding.APP_VERSION;
  branding.APP_VERSION = version;
  return {
    [Symbol.dispose]: () => {
      branding.APP_VERSION = before;
    },
  };
}

describe("versionSkew", () => {
  it.each([
    { kind: "npm-global", prefix: "/opt/node" },
    { kind: "npx" },
    { kind: "pnpm-dlx" },
    { kind: "bunx" },
    undefined,
  ] as const)("offers no command for %o: npm holds T3's program, not Resolver", (installation) => {
    expect(manualServerUpdateCommand("0.0.45", installation)).toBeNull();
  });

  it("updates only the proven install and safely quotes its paths", () => {
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "t3",
        baseDir: "/home/u/.t3",
      }),
    ).toBe("'t3' update --base-dir '/home/u/.t3' 0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "/opt/maria's bin/t3",
        baseDir: "/data/t3 home",
      }),
    ).toBe("'/opt/maria'\\''s bin/t3' update --base-dir '/data/t3 home' 0.0.45");
  });

  it("returns a mismatch when the server is behind the client", () => {
    expect(resolveVersionMismatch("0.0.33")).toEqual({
      clientVersion: "0.0.34",
      serverVersion: "0.0.33",
      hint: MISMATCH_HINT,
    });
  });

  it("does not warn when the server is ahead of the client", () => {
    expect(resolveVersionMismatch("0.0.35")).toBeNull();
    expect(resolveVersionMismatch("9.9.9")).toBeNull();
  });

  it.each(["0.0.34-nightly.20260823.1124"])(
    "warns when nightly server %s is behind a nightly client on the same release",
    (serverVersion) => {
      using _client = clientIs("0.0.34-nightly.20260824.1125");

      expect(resolveVersionMismatch(serverVersion)).toEqual({
        clientVersion: "0.0.34-nightly.20260824.1125",
        serverVersion,
        hint: MISMATCH_HINT,
      });
    },
  );

  it.each([
    ["an older build", "0.1.18-r202612291044", true],
    ["the same build", "0.1.18-r202612301200", false],
    ["a newer build", "0.1.18-r202701020304", false],
    ["a build of an older T3 release", "0.1.17-r202612311200", true],
    ["T3's own release", "0.1.18", false],
  ])("tells Resolver's own builds apart: %s", (_label, serverVersion, warns) => {
    using _client = clientIs("0.1.18-r202612301200");
    expect(resolveVersionMismatch(serverVersion) !== null).toBe(warns);
  });
});
