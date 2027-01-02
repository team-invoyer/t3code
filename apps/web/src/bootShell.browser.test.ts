import { describe, expect, it, vi } from "vite-plus/test";

import indexHtml from "../index.html?raw";
import { showBootError } from "./lib/bootError";
import "./index.css";

/** What index.css paints behind the app when no theme is chosen. */
function appBackground(theme: "light" | "dark") {
  const root = document.documentElement;
  const wasDark = root.classList.contains("dark");
  root.classList.toggle("dark", theme === "dark");
  const { backgroundColor } = getComputedStyle(document.body);
  root.classList.toggle("dark", wasDark);
  return backgroundColor;
}

/** The real page without its module script, so the test decides when the app mounts. */
async function openBootPage(theme = "light") {
  const frame = document.createElement("iframe");
  // The frame shares its origin with other tests, so the theme cannot go into the real storage.
  const storage = `{ getItem: (key) => (key === "t3code:theme" ? "${theme}" : null) }`;
  frame.srcdoc = indexHtml
    .replace(
      "<head>",
      `<head><script>Object.defineProperty(window, "localStorage", { value: ${storage} })</script>`,
    )
    .replace(/<script type="module"[^>]*><\/script>/, "");
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  const page = frame.contentDocument!;
  return {
    page,
    shell: page.getElementById("boot-shell")!,
    root: page.getElementById("root")!,
    [Symbol.dispose]: () => frame.remove(),
  };
}

describe("boot page", () => {
  it.each(["light", "dark"] as const)("fades on the app's own %s background", async (theme) => {
    using boot = await openBootPage(theme);
    const { page, shell, root } = boot;
    const background = (element: Element) => getComputedStyle(element).backgroundColor;
    const expected = appBackground(theme);
    expect([page.documentElement, page.body, shell].map(background)).toEqual(
      Array(3).fill(expected),
    );

    root.replaceChildren(page.createElement("main"));
    await vi.waitFor(() => expect(shell.parentElement).toBe(page.body));
    expect(background(shell)).toBe(expected);
    // Without a chosen theme the page takes its color from the body instead.
    delete page.documentElement.dataset.themeSelected;
    expect(background(shell)).toBe(expected);
  });

  it("fades out over the mounted app without blocking it, then is gone", async () => {
    using boot = await openBootPage();
    const { page, shell, root } = boot;
    const app = page.createElement("main");
    root.replaceChildren(app);

    await vi.waitFor(() => expect(shell.parentElement).toBe(page.body));
    expect(shell.inert).toBe(true);
    expect(root.firstElementChild).toBe(app);
    await vi.waitFor(() => expect(shell.isConnected).toBe(false), { timeout: 3_000 });
  });

  it("stays in place for the boot error", async () => {
    using boot = await openBootPage();
    const { page, shell, root } = boot;
    {
      using _console = vi.spyOn(console, "error").mockImplementation(() => {});
      using _findShell = vi.spyOn(document, "getElementById").mockReturnValue(shell);
      showBootError(new Error("broken"));
    }

    await new Promise((resolve) => page.defaultView!.requestAnimationFrame(resolve));
    expect(shell.parentElement).toBe(root);
    expect(shell.inert).toBe(false);
    expect(shell.textContent).toContain("Resolver failed to start");
  });
});
