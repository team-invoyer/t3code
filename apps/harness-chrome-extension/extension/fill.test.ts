import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { fillLoginForm } from "./fill.js";

const SENTINEL = "s3ntinel-Pa55-do-not-leak";
const ORIGIN = "https://staging.example.com";
const LOGIN = [
  { kind: "username", value: "tester@example.com" },
  { kind: "password", value: SENTINEL },
];

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

// Serves `html` at `url` (any origin, no network) and opens it in a fresh page.
async function open(html: string, url = `${ORIGIN}/login`) {
  const page = await browser.newPage();
  const consoleLines: string[] = [];
  page.on("console", (message) => consoleLines.push(message.text()));
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: `<!doctype html><body>${html}</body>` }),
  );
  await page.goto(url);
  return { page, consoleLines };
}

// executeScript serialises the function source into the page; evaluating that
// source there proves it needs nothing from its module.
function fill(
  page: Page,
  expectedOrigin: string,
  fields: ReadonlyArray<{ kind: string; value: string }>,
) {
  return page.evaluate(
    ([source, origin, values]) =>
      new Function(`return (${source})`)()(origin, values) as { status: string; filled: string[] },
    [fillLoginForm.toString(), expectedOrigin, fields] as const,
  );
}

const valueOf = (page: Page, selector: string) => page.locator(selector).inputValue();

describe("fillLoginForm", () => {
  it("fills username and password by autocomplete and fires input/change", async () => {
    const { page } = await open(`
      <form><input name="q" autocomplete="username">
      <input type="password" autocomplete="current-password" name="pw"></form>
      <script>
        window.seen = [];
        const pw = document.querySelector("[name=pw]");
        pw.addEventListener("input", () => seen.push("input"));
        pw.addEventListener("change", () => seen.push("change"));
      </script>`);

    expect(await fill(page, ORIGIN, LOGIN)).toEqual({
      status: "filled",
      filled: ["username", "password"],
    });
    expect(await valueOf(page, "[name=q]")).toBe("tester@example.com");
    expect(await valueOf(page, "[name=pw]")).toBe(SENTINEL);
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([
      "input",
      "change",
    ]);
  });

  it("falls back to the text input before the password field in the same form", async () => {
    const { page } = await open(`
      <input name="search">
      <form><input name="field_a"><input type="password" name="field_b"></form>`);
    expect((await fill(page, ORIGIN, LOGIN)).filled).toEqual(["username", "password"]);
    expect(await valueOf(page, "[name=search]")).toBe("");
    expect(await valueOf(page, "[name=field_a]")).toBe("tester@example.com");
  });

  it("writes through the native value setter, past an instance-level override like React's", async () => {
    const { page } = await open(`
      <input type="email" name="email"><input type="password" name="pw">
      <script>
        window.overrideWrites = [];
        Object.defineProperty(document.querySelector("[name=email]"), "value", {
          configurable: true,
          get() { return ""; },
          set(value) { overrideWrites.push(value); },
        });
      </script>`);
    await fill(page, ORIGIN, LOGIN);
    expect(
      await page.evaluate(() => {
        const el = document.querySelector("[name=email]") as HTMLInputElement;
        const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        return {
          overrideWrites: (window as unknown as { overrideWrites: string[] }).overrideWrites,
          value: native?.get?.call(el),
        };
      }),
    ).toEqual({ overrideWrites: [], value: "tester@example.com" });
  });

  it("fills a username-only first step of a two-step login", async () => {
    const { page } = await open(`<form><input type="text" name="login_id"></form>`);
    expect(await fill(page, ORIGIN, LOGIN)).toEqual({ status: "filled", filled: ["username"] });
    expect(await valueOf(page, "[name=login_id]")).toBe("tester@example.com");
  });

  it("fills a one-time code field", async () => {
    const { page } = await open(
      `<input name="code" autocomplete="one-time-code" inputmode="numeric">`,
    );
    expect(await fill(page, ORIGIN, [...LOGIN, { kind: "otp", value: "123456" }])).toEqual({
      status: "filled",
      filled: ["otp"],
    });
    expect(await valueOf(page, "[name=code]")).toBe("123456");
  });

  it("skips hidden, invisible, disabled, readonly and new-password inputs", async () => {
    const { page } = await open(`
      <input type="hidden" name="username">
      <div style="display:none"><input type="password" name="pw1"></div>
      <input type="password" name="pw2" style="visibility:hidden">
      <input type="password" name="pw3" disabled>
      <input type="password" name="pw4" readonly>
      <input type="password" name="pw5" autocomplete="new-password">`);
    expect(await fill(page, ORIGIN, LOGIN)).toEqual({ status: "field_not_found", filled: [] });
  });

  it("returns field_not_found on a page with no login inputs", async () => {
    const { page } = await open(`<p>Welcome</p><textarea></textarea>`);
    expect(await fill(page, ORIGIN, LOGIN)).toEqual({ status: "field_not_found", filled: [] });
  });

  it("refuses a page on another origin and writes nothing", async () => {
    const { page } = await open(
      `<input type="email" name="e"><input type="password" name="pw">`,
      "https://staging.example.com.evil.test/login",
    );
    expect(await fill(page, ORIGIN, LOGIN)).toEqual({ status: "origin_mismatch", filled: [] });
    expect(await valueOf(page, "[name=pw]")).toBe("");
  });

  it("treats another port or scheme as another origin", async () => {
    const onPort = await open(`<input type="password">`, "https://staging.example.com:8443/login");
    expect((await fill(onPort.page, ORIGIN, LOGIN)).status).toBe("origin_mismatch");
    const onHttp = await open(`<input type="password">`, "http://staging.example.com/login");
    expect((await fill(onHttp.page, ORIGIN, LOGIN)).status).toBe("origin_mismatch");
  });

  it("never submits, clicks or presses keys", async () => {
    const { page } = await open(`
      <form><input type="email"><input type="password"><button>Sign in</button></form>
      <script>
        window.actions = [];
        const form = document.querySelector("form");
        form.addEventListener("submit", (event) => { event.preventDefault(); actions.push("submit event"); });
        HTMLFormElement.prototype.submit = () => actions.push("submit()");
        HTMLFormElement.prototype.requestSubmit = () => actions.push("requestSubmit()");
        for (const type of ["click", "keydown", "keypress", "keyup"]) {
          document.addEventListener(type, () => actions.push(type), true);
        }
      </script>`);
    expect((await fill(page, ORIGIN, LOGIN)).status).toBe("filled");
    expect(await page.evaluate(() => (window as unknown as { actions: string[] }).actions)).toEqual(
      [],
    );
    expect(page.url()).toBe(`${ORIGIN}/login`);
  });

  it("keeps the secret out of the console and the result", async () => {
    const { page, consoleLines } = await open(`<input type="email"><input type="password">`);
    const result = await fill(page, ORIGIN, LOGIN);
    expect(result.status).toBe("filled");
    expect(JSON.stringify(result)).not.toContain(SENTINEL);
    expect(consoleLines.join("\n")).not.toContain(SENTINEL);
  });
});
