import { describe, expect, it } from "vite-plus/test";
import manifest from "../extension/manifest.json" with { type: "json" };
import { extensionIdFromKey, HOST_NAME, planInstall } from "./install.js";

const mainPath = decodeURIComponent(new URL("./main.js", import.meta.url).pathname);

describe("installer", () => {
  it("derives the pinned extension id from the manifest key", () => {
    expect(extensionIdFromKey(manifest.key)).toBe("cihpnhpehhfadcmmpbaghkmajafbidje");
  });

  it("keeps the extension's permissions minimal", () => {
    expect(manifest.permissions).toEqual(["nativeMessaging", "scripting"]);
    // captureVisibleTab (v3 mirror) requires <all_urls>; http/https alone are refused.
    expect(manifest.host_permissions).toEqual(["<all_urls>"]);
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
    expect(wrapper.content).toBe(
      [
        "#!/bin/sh",
        `exec '/opt/node'\\''s/bin/node' '${mainPath}' '--socket' '/Users/o/.harness/run/credentials.sock' '--secret-file' '/Users/o/Library/Application Support/Harness/native-host/host.secret' '--allowed-origin' 'chrome-extension://cihpnhpehhfadcmmpbaghkmajafbidje/' "$@"`,
        "",
      ].join("\n"),
    );
    expect(plan.secretPath).toBe(
      "/Users/o/Library/Application Support/Harness/native-host/host.secret",
    );
  });

  it("passes an overridden secret file to the host", () => {
    const plan = planInstall({
      home: "/Users/o",
      harnessHome: "/Users/o/.harness",
      nodePath: "/n",
      secretFile: "/Users/o/.secrets/h.secret",
    });
    expect(plan.secretPath).toBe("/Users/o/.secrets/h.secret");
    expect(plan.files[0]?.content).toContain(`'--secret-file' '/Users/o/.secrets/h.secret'`);
  });
});
