import { describe, expect, it } from "vite-plus/test";
import manifest from "../extension/manifest.json" with { type: "json" };
import { extensionIdFromKey, HOST_NAME, planInstall } from "./install.js";

describe("installer", () => {
  it("derives the pinned extension id from the manifest key", () => {
    expect(extensionIdFromKey(manifest.key)).toBe("cihpnhpehhfadcmmpbaghkmajafbidje");
  });

  it("keeps the extension's permissions minimal", () => {
    expect(manifest.permissions).toEqual(["nativeMessaging", "scripting"]);
    expect(manifest.host_permissions).toEqual(["http://*/*", "https://*/*"]);
    expect(Object.keys(manifest)).not.toContain("content_scripts");
  });

  it("plans a host manifest pinned to the extension and a wrapper pointing at the socket", () => {
    const plan = planInstall({
      home: "/Users/o",
      harnessHome: "/Users/o/.harness",
      nodePath: "/opt/node's/bin/node",
    });
    const [wrapper, hostManifest] = plan.files;
    if (!wrapper || !hostManifest) throw new Error("expected a wrapper and a host manifest");
    expect(hostManifest.path).toBe(
      `/Users/o/Library/Application Support/Google/Chrome/NativeMessagingHosts/${HOST_NAME}.json`,
    );
    expect(JSON.parse(hostManifest.content)).toEqual({
      name: HOST_NAME,
      description: "Harness credentials bridge",
      path: wrapper.path,
      type: "stdio",
      allowed_origins: ["chrome-extension://cihpnhpehhfadcmmpbaghkmajafbidje/"],
    });
    expect(wrapper.mode).toBe(0o700);
    expect(wrapper.content).toContain(`exec '/opt/node'\\''s/bin/node' `);
    expect(wrapper.content).toContain(`--socket '/Users/o/.harness/run/credentials.sock' "$@"`);
  });
});
