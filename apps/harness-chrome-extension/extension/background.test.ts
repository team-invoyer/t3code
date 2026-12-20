import { describe, expect, it, vi } from "vite-plus/test";
import { handleFill } from "../extension/background.js";

const fillMessage = {
  type: "fill",
  id: "1",
  tabId: 7,
  expectedOrigin: "https://staging.example.com",
  fields: [{ kind: "password", value: "pw" }, { kind: "cookie", value: "nope" }, null],
};

function fakeChrome(
  url: string | undefined,
  result: unknown = { status: "filled", filled: ["password"] },
) {
  const executeScript = vi.fn(async () => [{ result }]);
  return {
    executeScript,
    api: {
      tabs: { get: vi.fn(async () => ({ id: 7, url })) },
      scripting: { executeScript },
    },
  };
}

describe("handleFill", () => {
  it("injects into the top frame of the matching tab with known field kinds only", async () => {
    const { api, executeScript } = fakeChrome("https://staging.example.com/admin/login?next=/");
    expect(await handleFill(fillMessage, api)).toEqual({ status: "filled", filled: ["password"] });
    const [call] = executeScript.mock.calls[0] as unknown as [{ target: unknown; args: unknown[] }];
    expect(call.target).toEqual({ tabId: 7, frameIds: [0] });
    expect(call.args).toEqual(["https://staging.example.com", [{ kind: "password", value: "pw" }]]);
  });

  it("refuses a tab on another origin without injecting", async () => {
    const { api, executeScript } = fakeChrome("https://staging.example.com.evil.test/login");
    expect(await handleFill(fillMessage, api)).toEqual({ status: "origin_mismatch" });
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("refuses a tab whose URL it cannot read", async () => {
    const { api, executeScript } = fakeChrome(undefined);
    expect(await handleFill(fillMessage, api)).toEqual({ status: "origin_mismatch" });
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("reports a closed tab", async () => {
    const { api } = fakeChrome("https://staging.example.com/");
    api.tabs.get = vi.fn(async () => {
      throw new Error("No tab with id: 7");
    });
    expect(await handleFill(fillMessage, api)).toEqual({ status: "tab_not_found" });
  });

  it("passes the page's refusal through without a filled list", async () => {
    const { api } = fakeChrome("https://staging.example.com/", {
      status: "origin_mismatch",
      filled: [],
    });
    expect(await handleFill(fillMessage, api)).toEqual({ status: "origin_mismatch" });
  });
});
