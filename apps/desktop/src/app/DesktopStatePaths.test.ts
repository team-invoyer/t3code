import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { resolveDesktopBaseDir } from "./DesktopStatePaths.ts";

const baseDir = (t3Home: Option.Option<string>) =>
  resolveDesktopBaseDir({
    homeDirectory: "/home/user",
    joinPath: (...parts) => parts.join("/"),
    t3Home,
  });

// `.t3` is T3 Code's own folder, which may be in use on the same machine.
describe("resolveDesktopBaseDir", () => {
  it("uses Resolver's folder unless another one is configured", () => {
    expect(baseDir(Option.none())).toBe("/home/user/.harness");
    expect(baseDir(Option.some("  "))).toBe("/home/user/.harness");
    expect(baseDir(Option.some(" /data/resolver "))).toBe("/data/resolver");
  });
});
