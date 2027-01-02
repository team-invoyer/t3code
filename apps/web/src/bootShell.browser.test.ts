import { describe, expect, it, vi } from "vite-plus/test";

import indexHtml from "../index.html?raw";
import { showBootError } from "./lib/bootError";

/** The real page without its module script, so the test decides when the app mounts. */
async function openBootPage() {
  const frame = document.createElement("iframe");
  frame.srcdoc = indexHtml.replace(/<script type="module"[^>]*><\/script>/, "");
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
