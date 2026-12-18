// oxlint-disable effecttsgo/node-builtin-import -- the check under test reads file mode and owner straight from disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { callerOriginFrom, launchRefusal, readSecret } from "./launch.js";

const ORIGIN = "chrome-extension://cihpnhpehhfadcmmpbaghkmajafbidje/";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const launch = {
  callerOrigin: ORIGIN,
  allowedOrigin: ORIGIN,
  parentPath: CHROME,
  home: "/Users/o",
};

describe("callerOriginFrom", () => {
  const flags = ["--socket", "/s.sock", "--allowed-origin", ORIGIN];
  it("takes the origin Chrome appends", () => {
    expect(callerOriginFrom([...flags, ORIGIN])).toBe(ORIGIN);
  });
  it("never takes a flag value as the caller", () => {
    expect(callerOriginFrom(flags)).toBeUndefined();
    expect(callerOriginFrom([...flags, "chrome-extension://other/"])).toBe(
      "chrome-extension://other/",
    );
  });
});

describe("launchRefusal", () => {
  it("accepts Chrome launching the pinned extension's host", () => {
    expect(launchRefusal(launch)).toBeNull();
    expect(
      launchRefusal({
        ...launch,
        parentPath: "/Users/o/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      }),
    ).toBeNull();
  });

  it("refuses another parent process", () => {
    for (const parentPath of [
      "/bin/zsh",
      "/usr/local/bin/node",
      "/tmp/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]) {
      expect(launchRefusal({ ...launch, parentPath })).toBe("not launched by Google Chrome");
    }
  });

  it("refuses a missing or different caller origin", () => {
    expect(launchRefusal({ ...launch, callerOrigin: undefined })).toBe(
      "caller is not the Harness extension",
    );
    expect(
      launchRefusal({
        ...launch,
        callerOrigin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
      }),
    ).toBe("caller is not the Harness extension");
    expect(launchRefusal({ ...launch, allowedOrigin: undefined })).toBe(
      "caller is not the Harness extension",
    );
  });
});

describe("readSecret", () => {
  const dirs: string[] = [];
  afterEach(() =>
    dirs.splice(0).forEach((dir) => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );
  const secretFile = (content: string, mode: number) => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "hch-secret-"));
    dirs.push(dir);
    const path = NodePath.join(dir, "host.secret");
    NodeFS.writeFileSync(path, content, { mode });
    NodeFS.chmodSync(path, mode);
    return path;
  };
  const SECRET = "x".repeat(43);

  it("reads a 0600 secret of ours", () => {
    expect(readSecret(secretFile(`${SECRET}\n`, 0o600))).toBe(SECRET);
  });

  it("refuses a file others can read", () => {
    expect(() => readSecret(secretFile(SECRET, 0o644))).toThrow("secret file is not 0600 and ours");
    expect(() => readSecret(secretFile(SECRET, 0o640))).toThrow("secret file is not 0600 and ours");
  });

  it("refuses a file owned by someone else", () => {
    expect(() => readSecret(secretFile(SECRET, 0o600), (process.getuid?.() ?? 0) + 1)).toThrow(
      "secret file is not 0600 and ours",
    );
  });

  it("refuses a short secret", () => {
    expect(() => readSecret(secretFile("short", 0o600))).toThrow("secret is too short");
  });
});
