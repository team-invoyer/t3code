import { RegistryContext } from "@effect/atom-react";
import {
  type DeviceDetail,
  DeviceNotFoundError,
  DeviceOperationError,
  type DeviceSession,
} from "@t3tools/contracts/device";
import { type EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type HarnessTest,
  type HarnessTestAnswerInput,
  HarnessTestsError,
} from "@t3tools/contracts/harnessTests";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { steadyPresses } from "~/lib/steadyPresses";

import { MAC_B } from "../../../../test/computers";
import { act, fakeTimers, render } from "../../../../test/render";
import {
  harnessTest,
  liveCheckRegistry,
  TEST_COMPUTER,
  testChecks,
  testPictureRegistry,
  testQuestion,
} from "../../../../test/tests";
import { afterCommands, LiveCommands } from "./LiveCommands";
import type { TestPlace } from "./TestPictures";
import type { TestActions } from "./TestResult";
import { TestView } from "./TestView";
import type { SimulatorPanel } from "./useOpenSimulator";

const PIXEL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='800' height='500'/%3E";
const PICTURES: Record<string, string | null> = {
  ...Object.fromEntries(
    ["before.png", "now.png", "search.png", "shop.png"].map((file) => [file, `${PIXEL}#${file}`]),
  ),
  "phone.png": null,
};

const registries = new Map<string, AtomRegistry.AtomRegistry>();
/** One per test: what the owner began to answer lives in it, and over a reload in the storage. */
const ownRegistry = () => {
  const name = expect.getState().currentTestName ?? "";
  if (!registries.has(name)) localStorage.clear();
  const registry = registries.get(name) ?? AtomRegistry.make();
  registries.set(name, registry);
  return registry;
};

const NO_ACTIONS: TestActions = {
  send: null,
  takeBack: null,
  off: null,
  simulator: null,
  openChat: null,
  toChat: null,
  goOn: null,
  askAgain: null,
};
const view = (
  now: HarnessTest,
  options: {
    readonly read?: HarnessTest | null;
    readonly error?: string;
    readonly place?: TestPlace;
    readonly actions?: Partial<TestActions>;
    readonly registry?: AtomRegistry.AtomRegistry;
    readonly on?: EnvironmentId;
  } = {},
) => {
  const shown = (
    <div className="flex h-dvh flex-col bg-card">
      <TestView
        environmentId={options.on ?? TEST_COMPUTER}
        now={now}
        read={options.read === undefined ? now : options.read}
        error={options.error ?? null}
        place={options.place ?? "page"}
        actions={{ ...NO_ACTIONS, ...options.actions }}
      />
    </div>
  );
  return <RegistryContext value={options.registry ?? ownRegistry()}>{shown}</RegistryContext>;
};

/** An answer call that is held until the test settles it. */
const heldAnswers = () => {
  const calls: Array<{
    readonly input: HarnessTestAnswerInput;
    readonly settle: (result: "merged" | "held" | HarnessTestsError) => Promise<void>;
  }> = [];
  const send: NonNullable<TestActions["send"]> = (input) =>
    new Promise((resolve) => {
      calls.push({
        input,
        settle: (result) =>
          act(() =>
            resolve(
              result === "held"
                ? AsyncResult.success({ merged: null, held: true })
                : result === "merged"
                  ? AsyncResult.success({ merged: { number: 412, sha: null } })
                  : AsyncResult.failure(Cause.fail(result)),
            ),
          ),
      });
    });
  return { calls, send };
};
const buttons = (container: Element) =>
  [...container.querySelectorAll("[data-harness-test-answers] button")].map(
    (button) => button.textContent,
  );
const asked = harnessTest("ready", { question: testQuestion() });

describe("a test that is ready", () => {
  it("shows the pictures, what to check and the answers of its question, in these words", async () => {
    using registry = testPictureRegistry(asked, PICTURES);
    await using screen = await render(view(asked, { registry }));
    const { container } = screen;
    await expect
      .element(screen.getByRole("heading", { name: "Tested, ready for your check" }))
      .toBeVisible();
    expect(container.querySelector("header")!.textContent).toBe(
      "Tested, ready for your checkabout 2 minutes1 fault found and fixed on the way" +
        "6 of 6 passedSecurity: 1 found and fixed, nothing open",
    );
    expect(container.querySelectorAll("[data-harness-check-bar] > .bg-success")).toHaveLength(6);
    expect([...container.querySelectorAll("figcaption")].map((text) => text.textContent)).toEqual([
      "Brand menu before",
      "Brand menu now",
      "Search finds nothing",
      "Lithuanian shop, unchanged",
      "On the phone",
    ]);
    // One of them is not there any more.
    await vi.waitFor(() => {
      expect(container.querySelectorAll("[data-harness-test-picture] img")).toHaveLength(4);
      expect(container.querySelector('[data-harness-test-picture="phone.png"]')!.textContent).toBe(
        "The picture can't be loaded.",
      );
    });
    expect(
      [...container.querySelectorAll("section section li")].map((line) => line.textContent),
    ).toEqual([
      "1Open the brand menuKokkur is not in the list",
      '2Search for "kokkur"Nothing is found, no empty cards',
      "3Open the Lithuanian shopKokkur is still there",
    ]);
    await expect
      .element(screen.getByRole("link", { name: "Open test page · mac-a.example.ts.net" }))
      .toHaveAttribute("href", "https://mac-a.example.ts.net/lv/");
    expect(container.textContent).toContain(
      "I decidedOld links to its products open their category.",
    );
    expect(container.textContent).toContain("Not testedHow soon Google drops the pages.");
    expect(buttons(container)).toEqual(["Works, put it live", "Works, not live yet", "Not right"]);
    expect(container.textContent).toContain("Merges pull request 412. The shop updates itself.");
    expect(container.textContent).not.toMatch(/smoke|test-ok/i);
  });

  it("names the whole host of the test page, however long it is", async () => {
    const host = `${"account.".repeat(12)}example.test`;
    const test = harnessTest("ready", {
      question: testQuestion(),
      record: { address: { url: `https://${host}/sign-in`, account: "sam" } },
    });
    await using screen = await render(view(test));
    const link = screen.getByRole("link", { name: `Open test page · ${host}` });
    await expect.element(link).toBeVisible();
    const { clientWidth, scrollWidth } = link.element();
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  });

  it("opens a picture large, and the next one from there", async () => {
    using registry = testPictureRegistry(asked, PICTURES);
    await using screen = await render(view(asked, { registry }));
    await screen.getByRole("button", { name: "Open large: Brand menu now" }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("img", { name: "Brand menu now" })).toBeVisible();
    await dialog.getByRole("button", { name: "Next media" }).click();
    await expect.element(dialog.getByRole("img", { name: "Search finds nothing" })).toBeVisible();
  });

  it("lists what the security review left open on a click, and offers nothing that puts it live", async () => {
    const open = [{ severity: "high", title: "An order opens without sign-in" }];
    const { send } = heldAnswers();
    await using screen = await render(
      view(
        harnessTest("ready", {
          question: testQuestion({
            options: ["Works, not live yet", "Not right"],
            noLive: "1 serious finding open",
          }),
          record: {
            security: {
              state: "open",
              by: "codex",
              found: 1,
              fixed: 0,
              open,
              known: 3,
              note: null,
            },
          },
        }),
        { actions: { send } },
      ),
    );
    const title = page.getByText("An order opens without sign-in");
    await expect.element(screen.getByText("3 older gaps in packages")).toBeVisible();
    await expect.element(title).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Security: 1 serious finding open" }).click();
    await expect.element(title).toBeVisible();
    await expect.element(page.getByText("high", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Works, not live yet" })).toBeEnabled();
    await expect.element(page.getByText("1 serious finding open", { exact: true })).toBeVisible();
    expect(page.getByRole("button", { name: "Works, put it live" }).query()).toBeNull();
  });

  it("says why there is no picture, and where else to look when there is no address", async () => {
    await using screen = await render(
      view(
        harnessTest("ready", {
          question: testQuestion(),
          record: {
            pictures: [],
            screen: false,
            noScreenReason: "It only changes how the feed is read.",
            address: null,
            noAddressReason: "Mails would leave the copy.",
          },
        }),
      ),
    );
    await expect.element(screen.getByText("It only changes how the feed is read.")).toBeVisible();
    await expect.element(screen.getByText("Mails would leave the copy.")).toBeVisible();
    expect(screen.container.querySelector("a")).toBeNull();
  });

  it.each([
    [1170, false],
    [730, true],
  ])("stands in one column only where it is narrow, %s px wide", async (width, oneColumn) => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    await using _size = {
      [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
    };
    await page.viewport(width, 700);
    using registry = testPictureRegistry(asked, PICTURES);
    await using screen = await render(view(asked, { registry }));
    const place = (selector: string) =>
      screen.container.querySelector(selector)!.getBoundingClientRect();
    const pictures = place("figure");
    const answers = place("[data-harness-test-answers]");
    expect(answers.left > pictures.right).toBe(!oneColumn);
    // Before and now side by side; the others under them, or in the one row there is room for.
    const tops = [...screen.container.querySelectorAll("figure")].map(
      (figure) => figure.getBoundingClientRect().top,
    );
    expect(tops[1]).toBe(tops[0]);
    expect(Math.min(...tops.slice(2)) > tops[0]!).toBe(!oneColumn);
    // The owner reaches the buttons without scrolling past the pictures.
    expect(answers.bottom).toBeLessThanOrEqual(700);
    expect(screen.container.querySelector("section")!.scrollWidth).toBeLessThanOrEqual(width);
  });
});

it("leaves no gap in one column where a test has no picture", async () => {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await using _size = {
    [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
  };
  await page.viewport(730, 900);
  const reason = "It only changes how the feed is read.";
  await using screen = await render(
    view(harnessTest("ready", { record: { pictures: [], noScreenReason: reason } })),
  );
  const height = screen.getByText(reason).element().getBoundingClientRect().height;
  expect(height).toBeLessThan(40);
});

describe("the owner's answer", () => {
  it("goes out once, with the test and the question on screen", async () => {
    const { calls, send } = heldAnswers();
    await using screen = await render(view(asked, { actions: { send } }));
    const works = screen.getByRole("button", { name: "Works, put it live" });
    await act(() => {
      (works.element() as HTMLButtonElement).click();
      (works.element() as HTMLButtonElement).click();
    });
    expect(calls.map(({ input }) => input)).toEqual([
      {
        ticket: "ABC-330",
        run: "3f9a2c1e",
        requestId: "request-test",
        label: "Works, put it live",
        text: null,
      },
    ]);
    await expect.element(screen.getByRole("button", { name: "Not right" })).toBeDisabled();
    await calls[0]!.settle("merged");
    // Until the list no longer has the question: nothing can be answered twice.
    await expect.element(works).toBeDisabled();
  });

  it("keeps the buttons while the answer waits for checks, and says why it was not carried out", async () => {
    const held = { label: "Works, put it live", since: "2026-12-29T14:05:00Z" };
    const { calls, send } = heldAnswers();
    const at = (over: object) =>
      view(harnessTest("ready", { question: testQuestion(over) }), { actions: { send } });
    await using screen = await render(at({}));
    const works = screen.getByRole("button", { name: "Works, put it live" });
    await works.click();
    await calls[0]!.settle("held");
    await screen.rerender(at({ held }));
    await expect.element(screen.getByText("You said: Works, put it live")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Waits for checks" })).toBeVisible();
    await expect.element(works).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Works, not live yet" })).toBeEnabled();
    await screen.rerender(at({ refused: "A check of pull request 412 failed." }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("A check of pull request 412 failed.");
    await expect.element(screen.getByText(/^You said/u)).not.toBeInTheDocument();
    await works.click();
    expect(calls).toHaveLength(2);
  });

  const held = { label: "Works, put it live", since: "2026-12-29T14:05:00Z" };
  const keptYes = harnessTest("ready", { question: testQuestion({ held }) });

  it("takes a kept yes back the moment the owner says that it is not right, and says so", async () => {
    const { calls, send } = heldAnswers();
    const takeBack = vi.fn<NonNullable<TestActions["takeBack"]>>(async () =>
      AsyncResult.success({}),
    );
    const actions = { send, takeBack };
    await using screen = await render(view(keptYes, { actions }));
    await screen.getByRole("button", { name: "Not right" }).click();
    expect(takeBack).toHaveBeenCalledTimes(1);
    const text = screen.getByRole("textbox", { name: "What is not right" });
    await userEvent.fill(text, "The menu is empty");
    await screen.rerender(view(asked, { actions }));
    await expect.element(screen.getByText("Your yes is taken back")).toBeVisible();
    await expect.element(text).toHaveValue("The menu is empty");
    expect(calls).toEqual([]);
    // Without a yes there is nothing to take back.
    await screen.getByRole("button", { name: "Cancel" }).click();
    await screen.getByRole("button", { name: "Not right" }).click();
    expect(takeBack).toHaveBeenCalledTimes(1);
  });

  it("takes a yes back that was kept a moment ago, before the test's row says so", async () => {
    const { calls, send } = heldAnswers();
    const takeBack = vi.fn<NonNullable<TestActions["takeBack"]>>(async () =>
      AsyncResult.success({}),
    );
    await using screen = await render(view(asked, { actions: { send, takeBack } }));
    await screen.getByRole("button", { name: "Works, put it live" }).click();
    await calls[0]!.settle("held");
    await screen.getByRole("button", { name: "Not right" }).click();
    expect(takeBack).toHaveBeenCalledTimes(1);
  });

  it("does not open the owner's old words over a yes that waits", async () => {
    localStorage.clear();
    const { calls, send } = heldAnswers();
    const words = "The menu is empty";
    const loaded = (now: HarnessTest) =>
      view(now, { registry: AtomRegistry.make(), actions: { send } });
    {
      await using screen = await render(loaded(asked));
      await screen.getByRole("button", { name: "Not right" }).click();
      await userEvent.fill(screen.getByRole("textbox", { name: "What is not right" }), words);
      await screen.getByRole("button", { name: "Cancel" }).click();
      await screen.getByRole("button", { name: "Works, put it live" }).click();
      await calls[0]!.settle("held");
    }
    await using screen = await render(loaded(keptYes));
    await expect.element(screen.getByText("You said: Works, put it live")).toBeVisible();
    await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
    await expect.element(screen.getByText(words)).toBeVisible();
  });

  it("offers to take a kept yes back, at once, and says why it was too late", async () => {
    const late = Promise.withResolvers<void>();
    const takeBack = vi.fn<NonNullable<TestActions["takeBack"]>>(async () => {
      await late.promise;
      return AsyncResult.failure(
        Cause.fail(new HarnessTestsError({ reason: "closed", detail: "It is merged already." })),
      );
    });
    const actions = { send: vi.fn(), takeBack };
    await using screen = await render(view(keptYes, { actions }));
    await screen.getByRole("button", { name: "Don't put it live yet" }).click();
    expect(takeBack).toHaveBeenCalledTimes(1);
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    // What won ends the question, mostly before the answer is there.
    const merged = harnessTest("accepted", { merged: true });
    await screen.rerender(view(merged, { actions }));
    late.resolve();
    const why = screen.getByRole("alert");
    await expect.element(why).toHaveTextContent("It is merged already.");
    // It is about this run and this question, and over once the live version was checked or the
    // test itself says why nothing went live.
    const next = testQuestion({ requestId: RuntimeRequestId.make("next") });
    const notLive = { reason: "checks", text: "Its checks failed.", next: "", since: "" } as const;
    for (const other of [
      harnessTest("ready", { question: next }),
      harnessTest("accepted", { run: "4c0b7d92" }),
      harnessTest("ready", { notLive }),
      harnessTest("live", {
        record: { live: { state: "good", from: "Mac A", note: null, owed: [], at: null } },
      }),
    ]) {
      await screen.rerender(view(other, { actions }));
      await expect.element(why).not.toBeInTheDocument();
      await screen.rerender(view(merged, { actions }));
      await expect.element(why).toBeVisible();
    }
  });

  it("follows the live row while its record stays the same", async () => {
    const read = harnessTest("accepted", { merged: true });
    const at = (now: HarnessTest) => view(now, { read });
    await using screen = await render(at(read));
    const heading = (name: string) => screen.getByRole("heading", { name, exact: true });
    await screen.rerender(at({ ...read, commandsWait: true }));
    await expect.element(heading("Merged, the commands wait")).toBeVisible();
    const note = "The basket shows no price.";
    const live = { state: "bad" as const, from: "Mac B", note, owed: [], at: null };
    await screen.rerender(at(harnessTest("liveBad", { record: { live } })));
    await expect.element(heading("Live, a check failed")).toHaveClass("text-destructive");
    await expect.element(screen.getByText(`Mac B: ${note}`)).toBeVisible();
  });

  it("keeps what is not right as a draft, whatever happens to the question", async () => {
    const { send } = heldAnswers();
    const words = "The menu is empty";
    const at = (now: HarnessTest) => view(now, { actions: { send } });
    await using screen = await render(at(asked));
    await screen.getByRole("button", { name: "Not right" }).click();
    const text = screen.getByRole("textbox", { name: "What is not right" });
    await userEvent.fill(text, words);
    const draft = screen.getByRole("region", { name: "Written, not sent" });
    // It went live, was answered elsewhere, or the chat goes on by itself.
    for (const gone of ["live", "accepted", "fixing"] as const) {
      await screen.rerender(at(harnessTest(gone)));
      await expect.element(draft.getByText(words)).toBeVisible();
    }
    // The next question of the ticket begins with its answers, and with those words behind one.
    const next = harnessTest("ready", {
      run: "4c0b7d92",
      question: testQuestion({ requestId: RuntimeRequestId.make("next") }),
    });
    await screen.rerender(at(next));
    await expect.element(draft.getByText(words)).toBeVisible();
    await screen.getByRole("button", { name: "Not right" }).click();
    await expect.element(text).toHaveValue(words);
    await expect.element(draft).not.toBeInTheDocument();
    await screen.rerender(at(harnessTest("live")));
    await draft.getByRole("button", { name: "Discard" }).click();
    await expect.element(draft).not.toBeInTheDocument();
  });

  it("says why a merge was refused, and leaves the buttons", async () => {
    const { calls, send } = heldAnswers();
    await using screen = await render(view(asked, { actions: { send } }));
    await screen.getByRole("button", { name: "Works, put it live" }).click();
    await calls[0]!.settle(
      new HarnessTestsError({
        reason: "base-changed",
        detail: "main changed the same files. It is tested again first.",
      }),
    );
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("main changed the same files. It is tested again first.");
    expect(buttons(screen.container)).toEqual([
      "Works, put it live",
      "Works, not live yet",
      "Not right",
    ]);
    await screen.getByRole("button", { name: "Works, not live yet" }).click();
    expect(calls.map(({ input }) => input.label)).toEqual([
      "Works, put it live",
      "Works, not live yet",
    ]);
  });

  it("takes a refusal back with a newer record, not what the owner is writing", async () => {
    const { calls, send } = heldAnswers();
    await using screen = await render(view(asked, { actions: { send } }));
    await screen.getByRole("button", { name: "Works, put it live" }).click();
    await calls[0]!.settle(
      new HarnessTestsError({ reason: "needs-security", detail: "Security is not checked yet." }),
    );
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await screen.getByRole("button", { name: "Not right" }).click();
    const text = screen.getByRole("textbox", { name: "What is not right" });
    await userEvent.fill(text, "The menu");
    await screen.rerender(view({ ...asked, revision: "r2" }, { actions: { send } }));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(text).toHaveValue("The menu");
  });

  it("keeps what is not right over a reload until it is sent", async () => {
    localStorage.clear();
    const { calls, send } = heldAnswers();
    const words = "The menu is empty";
    const loaded = () => view(asked, { registry: AtomRegistry.make(), actions: { send } });
    {
      await using screen = await render(loaded());
      await screen.getByRole("button", { name: "Not right" }).click();
      await userEvent.fill(screen.getByRole("textbox", { name: "What is not right" }), words);
    }
    {
      await using screen = await render(loaded());
      await expect
        .element(screen.getByRole("textbox", { name: "What is not right" }))
        .toHaveValue(words);
      await screen.getByRole("button", { name: "Send" }).click();
      await calls[0]!.settle("merged");
    }
    await using screen = await render(loaded());
    await expect.element(screen.getByRole("button", { name: "Not right" })).toBeVisible();
    await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
  });

  it("keeps the owner's words while a newer record is read, and says when that fails", async () => {
    const { send } = heldAnswers();
    const newer = { ...asked, revision: "r2" };
    await using screen = await render(view(asked, { actions: { send } }));
    await screen.getByRole("button", { name: "Not right" }).click();
    const text = screen.getByRole("textbox", { name: "What is not right" });
    await userEvent.fill(text, "The menu");
    await screen.rerender(view(newer, { read: asked, actions: { send } }));
    await expect.element(text).not.toBeInTheDocument();
    expect(screen.container.querySelector("[role=alert]")).toBeNull();
    await screen.rerender(view(newer, { read: asked, error: "No answer.", actions: { send } }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent("No answer.");
    await screen.rerender(view(newer, { actions: { send } }));
    await expect.element(text).toHaveValue("The menu");
  });

  it("stays on its way when the owner looks at the test in another place", async () => {
    const { calls, send } = heldAnswers();
    const works = page.getByRole("button", { name: "Works, put it live" });
    {
      await using _tab = await render(view(asked, { actions: { send } }));
      await works.click();
    }
    await using _chat = await render(view(asked, { place: "chat", actions: { send } }));
    await expect.element(works).toBeDisabled();
    await calls[0]!.settle(
      new HarnessTestsError({ reason: "merge-refused", detail: "A check is red." }),
    );
    await expect.element(page.getByRole("alert")).toHaveTextContent("A check is red.");
    await expect.element(works).toBeEnabled();
    expect(calls.length).toBe(1);
  });

  it('sends "Not right" only with what the owner wrote, and keeps it when it did not arrive', async () => {
    const { calls, send } = heldAnswers();
    await using screen = await render(view(asked, { actions: { send } }));
    await screen.getByRole("button", { name: "Not right" }).click();
    const text = screen.getByRole("textbox", { name: "What is not right" });
    const sendIt = screen.getByRole("button", { name: "Send" });
    await expect.element(sendIt).toBeDisabled();
    await userEvent.fill(text, "  \n ");
    await expect.element(sendIt).toBeDisabled();
    expect(calls).toEqual([]);
    await userEvent.fill(text, " The menu is too wide. ");
    await sendIt.click();
    expect(calls[0]!.input).toMatchObject({ label: "Not right", text: "The menu is too wide." });
    await calls[0]!.settle(new HarnessTestsError({ reason: "unexpected", detail: "No answer." }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent("No answer.");
    await expect.element(text).toHaveValue(" The menu is too wide. ");
  });

  it("is not offered for a test that changed since it was read, nor by this window's rights", async () => {
    const { send } = heldAnswers();
    await using screen = await render(
      view({ ...asked, revision: "r2" }, { read: asked, actions: { send } }),
    );
    await expect.element(screen.getByText("Brand menu now")).toBeVisible();
    expect(buttons(screen.container)).toEqual([]);
    await screen.rerender(view(asked, { actions: { send: null, off: "Mac A is not connected." } }));
    await expect.element(screen.getByText("Mac A is not connected.")).toBeVisible();
    for (const name of ["Works, put it live", "Works, not live yet", "Not right"]) {
      await expect.element(screen.getByRole("button", { name })).toBeDisabled();
    }
  });

  it("asks a risky one twice: first whether it works, then whether it goes live", async () => {
    const risky = { risky: true, riskReasons: ["changes how money is taken"] };
    await using screen = await render(
      view(
        harnessTest("ready", {
          question: testQuestion({ options: ["Works", "Works, not live yet", "Not right"] }),
          record: risky,
        }),
      ),
    );
    await expect
      .element(
        screen.getByText(
          "Risky: changes how money is taken. You are asked once more before it goes live.",
        ),
      )
      .toBeVisible();
    expect(buttons(screen.container)).toEqual(["Works", "Works, not live yet", "Not right"]);
    await screen.rerender(
      view(
        harnessTest("accepted", {
          question: testQuestion({
            kind: "go-live",
            text: "Payments change for all orders. Undo: revert the merge. go-live origin/main aaaaaaaaaaaa",
            options: ["Put it live", "Not yet"],
          }),
          record: risky,
        }),
      ),
    );
    await expect.element(screen.getByRole("heading", { name: "Put it live now?" })).toBeVisible();
    await expect
      .element(screen.getByText("Payments change for all orders. Undo: revert the merge."))
      .toBeVisible();
    expect(buttons(screen.container)).toEqual(["Put it live", "Not yet"]);
  });

  it("names what a screen would not draw in its title, its question and how it goes live", async () => {
    const odd = "Up\u202Eload";
    const test = harnessTest("ready", {
      question: testQuestion({
        kind: "go-live",
        text: `Put it live now?\n${odd}`,
        options: ["Put it live", "Not yet"],
      }),
      record: { base: "re\u200Blease", goesLive: "Merges, then up\u200Bload.", title: odd },
    });
    await using screen = await render(view(test, { place: "chat" }));
    await expect.element(screen.getByText("U+200B").first()).toBeVisible();
    expect(screen.getByText("U+200B").elements()).toHaveLength(2);
    // Its title and its question.
    expect(screen.getByText("U+202E").elements()).toHaveLength(2);
    expect(screen.container.textContent).not.toMatch(/[\u202E\u200B]/u);
  });

  it("asks one with commands twice, and names them before anything is merged", async () => {
    const goesLive = "The merge, then an upload.";
    await using screen = await render(
      view(
        harnessTest("ready", {
          question: testQuestion({ second: "commands" }),
          record: { goesLive },
        }),
      ),
    );
    await expect
      .element(screen.getByText("You are asked once more, with the commands."))
      .toBeVisible();
    const text = "Put it live now?\nCommands on the live system:\n  ssh app 'bin/reload'";
    const second = harnessTest("accepted", {
      question: testQuestion({ kind: "go-live", text, options: ["Put it live", "Not yet"] }),
      record: { goesLive },
    });
    await screen.rerender(view(second));
    await expect.element(screen.getByRole("heading", { name: "Put it live now?" })).toBeVisible();
    await expect.element(screen.getByText(/bin\/reload/u)).toBeVisible();
    await expect.element(screen.getByText(goesLive)).toBeVisible();
    await expect.element(screen.getByText("Into main")).toBeVisible();
    await screen.rerender(view({ ...second, merged: true }));
    await expect
      .element(screen.getByRole("heading", { name: "Merged, the commands wait" }))
      .toBeVisible();
    await expect.element(screen.getByText(/bin\/reload/u)).toBeVisible();
    expect(screen.container.textContent).not.toContain(goesLive);
    expect(screen.container.textContent).not.toContain("Into main");
  });

  it.each(["chat", "page"] as const)(
    "never cuts one of four answers, on a second row where they need it (%s)",
    async (place) => {
      const before = { width: window.innerWidth, height: window.innerHeight };
      await using _size = {
        [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
      };
      const computer = "Mac B";
      const four = harnessTest("ready", {
        question: testQuestion({
          options: [
            `Works, live when ${computer} is on`,
            "Urgent, put it live now",
            "Works, not live yet",
            "Not right",
          ],
          away: { computer, onlyThere: false },
        }),
      });
      await using screen = await render(view(four, { place, actions: { send: vi.fn() } }));
      await expect.element(screen.getByRole("button", { name: "Not right" })).toBeVisible();
      for (const width of [1000, 740, 620, 420]) {
        await page.viewport(width, 800);
        const answers = [
          ...screen.container.querySelectorAll<HTMLElement>("[data-harness-test-answers] button"),
        ];
        expect(answers).toHaveLength(4);
        await vi.waitFor(() =>
          expect(
            answers
              .filter((button) => button.scrollWidth > button.clientWidth)
              .map((button) => button.textContent),
            `${width} px`,
          ).toEqual([]),
        );
        const right = answers[0]!
          .closest("[data-harness-test-body]")!
          .getBoundingClientRect().right;
        for (const button of answers) {
          expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(right);
        }
      }
    },
  );

  it("says in red that the live check failed, and what", async () => {
    const note = "The basket shows no price.";
    const live = { state: "bad" as const, from: "Mac B", note, owed: [], at: null };
    const openChat = vi.fn();
    const bad = harnessTest("liveBad", { record: { live } });
    await using screen = await render(view(bad, { actions: { openChat } }));
    const heading = screen.getByRole("heading", { name: "Live, a check failed" }).element();
    const reason = screen.getByText(`Mac B: ${note}`).element();
    expect(getComputedStyle(heading).color).toBe(getComputedStyle(reason).color);
    expect(getComputedStyle(reason).color).not.toBe(getComputedStyle(document.body).color);
    await screen.getByRole("button", { name: "Open chat" }).click();
    expect(openChat).toHaveBeenCalledTimes(1);
  });

  it("names the computer that is off", async () => {
    await using screen = await render(
      view(
        harnessTest("ready", {
          question: testQuestion({
            options: ["Works, live when Mac B is on", "Urgent, put it live now", "Not right"],
            away: { computer: "Mac B", onlyThere: false },
          }),
        }),
      ),
    );
    await expect.element(screen.getByText("Your Mac B is off")).toBeVisible();
    await expect.element(screen.getByText(/^Urgent: Mac A puts it live/)).toBeVisible();
    expect(buttons(screen.container)).toEqual([
      "Works, live when Mac B is on",
      "Urgent, live now",
      "Not right",
    ]);
  });
});

const LIST = "Commands for the live server";

it("shows the commands of the second question as they run, to the last space", async () => {
  const commands = ["ssh app 'bin/smoke  --all'", "artisan  migrate"];
  const send = vi.fn<NonNullable<TestActions["send"]>>(() => new Promise(() => {}));
  await using screen = await render(
    view(
      harnessTest("accepted", {
        question: testQuestion({
          kind: "go-live",
          text: `Put it live? Undo: revert.\nCommands on the live system:\n  ${commands.join("\n  ")}\ngo-live origin/main aaaaaaaaaaaa`,
          options: ["Put it live", "Not yet"],
        }),
      }),
      { actions: { send } },
    ),
  );
  await expect.element(screen.getByText("Put it live? Undo: revert.")).toBeVisible();
  const list = screen.getByRole("list", { name: LIST }).element();
  // As drawn, not as in the markup.
  expect([...list.children].map((command) => (command as HTMLElement).innerText)).toEqual(commands);
  // They stand there whole, so one press is enough.
  await screen.getByRole("button", { name: "Put it live" }).click();
  expect(send).toHaveBeenCalledOnce();
});

it("shows a long gap in a command as a gap, and it still can be allowed", async () => {
  const send = vi.fn<NonNullable<TestActions["send"]>>(() => new Promise(() => {}));
  const command = `ls${" ".repeat(240)}/tmp  ${"y".repeat(33)}  end`;
  await using screen = await render(
    view(
      harnessTest("accepted", {
        question: testQuestion({
          kind: "go-live",
          text: `Put it live?\nCommands on the live system:\n  ${command}`,
          options: ["Put it live", "Not yet"],
        }),
      }),
      { actions: { send } },
    ),
  );
  const row = screen.getByRole("list", { name: LIST }).element().children[0]!;
  const range = document.createRange();
  range.selectNodeContents(row);
  // The gap fills lines of its own.
  expect(range.getClientRects().length).toBeGreaterThanOrEqual(5);
  await screen.getByRole("button", { name: "Put it live" }).click();
  expect(send).toHaveBeenCalledOnce();
});

it.each(["page", "chat"] as const)(
  "lets no answer allow commands that were not all on screen, whatever its button (%s)",
  async (place) => {
    const send = vi.fn<NonNullable<TestActions["send"]>>(() => new Promise(() => {}));
    const commands = Array.from(
      { length: 20 },
      (_, line) => `ssh app 'bin/step-${line} ${"x".repeat(60)}'`,
    );
    await using screen = await render(
      view(
        harnessTest("accepted", {
          question: testQuestion({
            kind: "go-live",
            text: `Put it live?\nCommands on the live system:\n  ${commands.join("\n  ")}`,
            options: ["Works", "Put it live", "Not yet"],
          }),
        }),
        { place, actions: { send } },
      ),
    );
    const list = screen.getByRole("list", { name: LIST }).element();
    for (const name of ["Works", "Put it live"]) {
      const before = list.scrollTop;
      // What has just come into view is not read yet, so a press right after leads nowhere.
      await vi.waitFor(async () => {
        await screen.getByRole("button", { name, exact: true }).click();
        expect(list.scrollTop).toBeGreaterThan(before);
      }, 5_000);
      expect(list.scrollTop - before).toBeLessThanOrEqual(list.clientHeight);
    }
    // At the end at once, the middle is still missing.
    list.scrollTop = list.scrollHeight;
    await screen.getByRole("button", { name: "Put it live", exact: true }).click();
    expect(send).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      await screen.getByRole("button", { name: "Put it live", exact: true }).click();
      expect(send).toHaveBeenCalledOnce();
    }, 15_000);
  },
);

it.each([
  ["page", 730],
  ["chat", 730],
] as const)(
  "has the second question over the pictures in one column, on the %s",
  async (place, width) => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    await using _size = {
      [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
    };
    await page.viewport(width, 700);
    const second = testQuestion({
      kind: "go-live",
      text: "Undo: revert.\nCommands on the live system:\n  ssh app migrate",
      options: ["Put it live", "Not yet"],
    });
    await using screen = await render(
      view(harnessTest("accepted", { question: second }), { place }),
    );
    // "Put it live" is always in reach there, so what it does and allows is seen without scrolling.
    const asks = screen.getByText("Undo: revert.").element().getBoundingClientRect();
    expect(asks.top).toBeLessThan(
      screen.container.querySelector("figure")!.getBoundingClientRect().top,
    );
    const list = screen.getByRole("list", { name: LIST }).element().getBoundingClientRect();
    expect(list.top).toBeGreaterThan(0);
    expect(list.bottom).toBeLessThan(700);
  },
);

describe("the live step on another computer", () => {
  const pictures = { environmentId: MAC_B, ticket: "ABC-330", run: "11111111" };
  const done = harnessTest("live", {
    liveStep: { computer: "Mac B", state: "done", since: "2026-12-29T14:10:00Z", pictures },
  });
  // Nobody finishes a live check, and its pictures can be with its checks alone.
  const check = harnessTest("testing", {
    run: "11111111",
    record: {
      pictures: [],
      checks: testChecks("p", ["Smoke test of the live shop"]).map((one) => ({
        ...one,
        picture: "live.png",
      })),
    },
  });
  const live = (
    known: Parameters<typeof liveCheckRegistry>[0],
    answer: AsyncResult.AsyncResult<HarnessTest, Error> = AsyncResult.success(check),
  ) => liveCheckRegistry(known, check, answer, { "live.png": `${PIXEL}#live.png` });
  const BOTH = { a: "connected", b: "connected" } as const;

  it("stands where the answers were", async () => {
    const waits = harnessTest("accepted", {
      liveStep: { computer: "Mac B", state: "waiting", since: "2026-12-29T14:10:00Z" },
    });
    await using screen = await render(view(waits));
    await expect.element(screen.getByRole("heading", { name: "Waits for Mac B" })).toBeVisible();
    // The heading says it, so nothing says it again.
    expect(screen.getByText("Waits for your Mac B").query()).toBeNull();
    await expect.element(screen.getByText("Goes on once it is on.")).toBeVisible();
    expect(buttons(screen.container)).toEqual([]);
  });

  const step = (over: Partial<NonNullable<HarnessTest["liveStep"]>> = {}) =>
    harnessTest("accepted", {
      liveStep: {
        computer: "Mac B",
        state: "waiting",
        since: "2026-12-29T14:10:00Z",
        canTakeBack: true,
        ...over,
      },
    });
  const { liveStep: _taken, ...gone } = step();

  it("is told as it stands now, without a new record", async () => {
    const read = step();
    const { canTakeBack: _, ...running } = step({ state: "running" }).liveStep!;
    await using screen = await render(view({ ...read, liveStep: running }, { read }));
    const heading = screen.getByRole("heading", { name: "Live step on Mac B" });
    await expect.element(heading).toBeVisible();
    expect(screen.getByText("Goes on once it is on.").query()).toBeNull();
    await screen.rerender(view(gone, { read }));
    await expect.element(heading).not.toBeInTheDocument();
  });

  it("is taken back by the first press, once, while it waits", async () => {
    const calls: Array<(result: AsyncResult.AsyncResult<object, HarnessTestsError>) => void> = [];
    const takeBack: NonNullable<TestActions["takeBack"]> = () =>
      new Promise((resolve) => calls.push(resolve as never));
    const actions = { takeBack };
    await using screen = await render(view(step(), { actions }));
    const button = screen.getByRole("button", { name: "Don't put it live yet" });
    await userEvent.dblClick(button);
    expect(calls).toHaveLength(1);
    expect(screen.getByRole("alertdialog").query()).toBeNull();
    await expect.element(button).toBeDisabled();
    const late = "Merged. The commands wait.";
    await act(() =>
      calls[0]!(
        AsyncResult.failure(Cause.fail(new HarnessTestsError({ reason: "closed", detail: late }))),
      ),
    );
    await expect.element(screen.getByRole("alert")).toHaveTextContent(late);
    await expect.element(button).toBeEnabled();

    // Taken back: the button stays off until the step is gone, and what was refused goes with it.
    await button.click();
    await act(() => calls[1]!(AsyncResult.success({})));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(button).toBeDisabled();
    await screen.rerender(view(gone, { actions }));
    await expect.element(button).not.toBeInTheDocument();
    // Allowed once more, it can be taken back once more.
    await screen.rerender(view(step({ since: "2026-12-29T16:00:00Z" }), { actions }));
    await expect.element(button).toBeEnabled();
  });

  it("shows the command it stopped at as it is, with what ran before, and can be left so", async () => {
    const stoppedAt = { command: "ssh app 'rm -r  old'", ran: ["rsync -a public/ app:/srv/"] };
    const { canTakeBack: _, ...merged } = step({
      state: "stopped",
      stoppedAt,
      canStopCommands: true,
      commands: true,
    }).liveStep!;
    const takeBack = vi.fn(() => Promise.resolve(AsyncResult.success({})));
    const actions = { takeBack, askAgain: <button type="button">Ask me again</button> };
    const stopped = { ...harnessTest("liveOwed"), liveStep: merged };
    await using screen = await render(view(stopped, { actions }));
    const title = "Stopped: a command you didn't allow";
    await expect.element(screen.getByRole("heading", { name: title })).toBeVisible();
    expect(screen.getByText(title).elements()).toHaveLength(1);
    expect(screen.getByRole("list", { name: "Not allowed" }).element().textContent).toBe(
      stoppedAt.command,
    );
    expect(screen.getByRole("list", { name: "Ran before it" }).element().textContent).toBe(
      stoppedAt.ran[0],
    );
    await expect.element(screen.getByRole("button", { name: "Ask me again" })).toBeVisible();
    await screen.getByRole("button", { name: "Leave it" }).click();
    expect(takeBack).toHaveBeenCalledOnce();
    // Asked again, the question has the command and the answers.
    await screen.rerender(view({ ...stopped, question: testQuestion() }, { actions }));
    await expect
      .element(screen.getByRole("button", { name: "Ask me again" }))
      .not.toBeInTheDocument();
  });

  it("says what the owner answered in place of that nothing is asked", async () => {
    const answered = { label: "Works, live when Mac B is on", at: "2026-12-29T14:05:00Z" };
    await using screen = await render(view({ ...harnessTest("ready"), answered }));
    await expect
      .element(screen.getByRole("heading", { name: "You said: Works, live when Mac B is on" }))
      .toBeVisible();
    expect(screen.container.querySelector("header")!.textContent).toMatch(/\d:05/u);
    expect(screen.getByText("Nothing is asked about it now.").query()).toBeNull();
  });

  it("says that the merge stays once its commands are taken back", async () => {
    const { canTakeBack: _, ...merged } = step({ canStopCommands: true }).liveStep!;
    const said = "It is merged already. Mac B does nothing on the live system.";
    const actions = { takeBack: () => Promise.resolve(AsyncResult.success({ said })) };
    await using screen = await render(view({ ...step(), liveStep: merged }, { actions }));
    await screen.getByRole("button", { name: "Don't put it live yet" }).click();
    await screen.rerender(view(gone, { actions }));
    await expect.element(screen.getByText(said)).toBeVisible();
    // Another step came and went: the word was about the one before it.
    await screen.rerender(view(step({ since: "2026-12-29T16:00:00Z" }), { actions }));
    await expect.element(screen.getByText(said)).not.toBeInTheDocument();
    await screen.rerender(view(gone, { actions }));
    await expect.element(screen.getByText("Waits for your Mac B")).not.toBeInTheDocument();
    expect(screen.getByText(said).query()).toBeNull();
  });

  it("says that the chat did not hear it, also once the step is gone", async () => {
    const detail = "Mac B leaves it alone now, but the chat did not hear it. Tell the chat.";
    const refused = AsyncResult.failure<never, HarnessTestsError>(
      Cause.fail(new HarnessTestsError({ reason: "unexpected", detail })),
    );
    const actions = { takeBack: () => Promise.resolve(refused) };
    await using screen = await render(view(step(), { actions }));
    await screen.getByRole("button", { name: "Don't put it live yet" }).click();
    await screen.rerender(view(gone, { actions }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent(detail);
    // It says nothing about the test of another ticket.
    await screen.rerender(view({ ...gone, ticket: "ABC-901" }, { actions }));
    await expect.element(screen.getByText("How soon Google drops the pages.")).toBeVisible();
    expect(screen.getByRole("alert").query()).toBeNull();
  });

  it("shows the command it stopped at once, where the open question asks about it", async () => {
    const stoppedAt = { command: "ssh app 'artisan migrate'", ran: ["ssh app 'bin/reload'"] };
    const stopped = (commands: ReadonlyArray<string>) =>
      view(
        harnessTest("accepted", {
          merged: true,
          question: testQuestion({
            kind: "go-live",
            text: ["Put it live now?", "Commands on the live system:", ...commands].join("\n  "),
            options: ["Put it live", "Not yet"],
          }),
          liveStep: {
            computer: "Mac B",
            state: "stopped",
            since: "2026-12-29T14:10:00Z",
            canStopCommands: true,
            stoppedAt,
          },
        }),
        { actions: { takeBack: vi.fn() } },
      );
    await using screen = await render(stopped([stoppedAt.command, "ssh app 'artisan up'"]));
    const heading = screen.getByRole("heading", { name: "Stopped: a command you didn't allow" });
    await expect.element(heading).toHaveClass("text-destructive");
    const shown = () => screen.container.textContent!.split(stoppedAt.command).length - 1;
    expect(shown()).toBe(1);
    await expect
      .element(screen.getByRole("list", { name: "Commands for the live server" }))
      .toHaveTextContent(`${stoppedAt.command}ssh app 'artisan up'`);
    await expect
      .element(screen.getByRole("list", { name: "Ran before it" }))
      .toHaveTextContent(stoppedAt.ran[0]!);
    expect(screen.getByText("On Mac B").query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: "Leave it" })).toBeEnabled();
    // Asked about something else, the owner still sees what was not allowed.
    await screen.rerender(stopped(["ssh app 'artisan up'"]));
    await expect
      .element(screen.getByRole("list", { name: "Not allowed" }))
      .toHaveTextContent(stoppedAt.command);
    await expect.element(screen.getByText("On Mac B")).toBeVisible();
  });

  it("looks at its commands until all were seen, and again when they are others", async () => {
    using _timers = fakeTimers();
    using looks = vi.spyOn(Range.prototype, "getClientRects");
    const question = {
      environmentId: TEST_COMPUTER,
      requestId: RuntimeRequestId.make("many-commands"),
    };
    const list = (name: string) => (
      <LiveCommands
        {...question}
        commands={Array.from({ length: 15 }, (_, line) => `${name} ${line}`)}
      />
    );
    const looksIn = (ms: number) => {
      const before = looks.mock.calls.length;
      vi.advanceTimersByTime(ms);
      return looks.mock.calls.length - before;
    };
    const runs = vi.fn();
    await using screen = await render(list("step"));
    const box = page.getByRole("list", { name: "Commands for the live server" });
    expect(looksIn(1_000)).toBeGreaterThan(0);
    for (let step = 0; step < 6; step += 1) {
      box.element().scrollTop += 100;
      vi.advanceTimersByTime(1_000);
    }
    expect(looksIn(10_000)).toBe(0);
    afterCommands(question, runs);
    expect(runs).toHaveBeenCalledOnce();

    await screen.rerender(list("task"));
    await expect.element(page.getByText("task 0")).toBeVisible();
    afterCommands(question, runs);
    expect(runs).toHaveBeenCalledOnce();
    expect(looksIn(1_000)).toBeGreaterThan(0);
  });

  it("lets nothing run for the commands that another computer lists under the same id", async () => {
    using _timers = fakeTimers();
    const requestId = RuntimeRequestId.make("same-id");
    const here = { environmentId: TEST_COMPUTER, requestId };
    const there = { environmentId: MAC_B, requestId };
    const runs = vi.fn();
    await using _screen = await render(
      <>
        <LiveCommands {...here} commands={["one step"]} />
        <LiveCommands {...there} commands={Array.from({ length: 15 }, (_, line) => `${line}`)} />
      </>,
    );
    await expect.element(page.getByText("one step")).toBeVisible();
    vi.advanceTimersByTime(3_000);
    afterCommands(there, runs);
    expect(runs).not.toHaveBeenCalled();
    afterCommands(here, runs);
    expect(runs).toHaveBeenCalledOnce();
  });

  it("still takes an answer for a question that has the same id on another computer", async () => {
    const { calls, send } = heldAnswers();
    await using screen = await render(view(asked, { actions: { send } }));
    const yes = screen.getByRole("button", { name: "Works, put it live" });
    await yes.click();
    await calls[0]!.settle("merged");
    await expect.element(yes).toBeDisabled();
    await screen.rerender(view(asked, { actions: { send }, on: MAC_B }));
    await expect.element(yes).toBeEnabled();
    await screen.rerender(view(asked, { actions: { send } }));
    await expect.element(yes).toBeDisabled();
  });

  it("sends what is not right only by a press that was meant for it", async () => {
    using _steady = {
      [Symbol.dispose]: () => Object.assign(steadyPresses, { isWaiting: false }),
    };
    const { calls, send } = heldAnswers();
    await using screen = await render(view(asked, { actions: { send } }));
    await screen.getByRole("button", { name: "Not right" }).click();
    await userEvent.fill(screen.getByRole("textbox", { name: "What is not right" }), "It is empty");
    steadyPresses.isWaiting = true;
    await screen.getByRole("button", { name: "Send" }).click();
    expect(calls).toHaveLength(0);
    steadyPresses.isWaiting = false;
    await screen.getByRole("button", { name: "Send" }).click();
    expect(calls).toHaveLength(1);
  });

  it("calls it no fault when another window answered first", async () => {
    const send = vi.fn(async () =>
      AsyncResult.failure<never, HarnessTestsError>(
        Cause.fail(new HarnessTestsError({ reason: "closed", detail: "It is closed." })),
      ),
    );
    const asked = harnessTest("ready", { question: testQuestion() });
    await using screen = await render(view(asked, { actions: { send } }));
    const works = screen.getByRole("button", { name: "Works, not live yet" });
    await works.click();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    // The server says the same while an answer is on its way, and then the question can stay open.
    await expect.element(works).toBeEnabled();
    expect(screen.getByRole("alert").query()).toBeNull();
    expect(screen.getByText("It is closed.").query()).toBeNull();
    const answered = { label: "Works, put it live", at: "2026-12-29T14:05:00Z" };
    await screen.rerender(view({ ...asked, question: null, answered }, { actions: { send } }));
    await expect.element(screen.getByText("You said: Works, put it live")).toBeVisible();
  });

  it("forgets a refusal once the test is asked about again", async () => {
    const refused = AsyncResult.failure<never, HarnessTestsError>(
      Cause.fail(new HarnessTestsError({ reason: "closed", detail: "Nothing waits." })),
    );
    const actions = { takeBack: () => Promise.resolve(refused) };
    await using screen = await render(view(step(), { actions }));
    await screen.getByRole("button", { name: "Don't put it live yet" }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Nothing waits.");
    await screen.rerender(view({ ...gone, question: testQuestion() }, { actions }));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("can't be taken back too late, and says why this window can't", async () => {
    const { canTakeBack: _, ...late } = step().liveStep!;
    const takeBack = () => Promise.resolve(AsyncResult.success({}));
    await using screen = await render(
      view({ ...step(), liveStep: late }, { actions: { takeBack } }),
    );
    const button = screen.getByRole("button", { name: "Don't put it live yet" });
    await expect.element(screen.getByRole("heading", { name: "Waits for Mac B" })).toBeVisible();
    expect(button.query()).toBeNull();
    const off = "This window may only read. Pair it again with full access.";
    await screen.rerender(view(step(), { actions: { off } }));
    await expect.element(button).toBeDisabled();
    await expect.element(screen.getByText(off)).toBeVisible();
  });

  it("shows the pictures of its check from the computer that has them", async () => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    await using _size = {
      [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
    };
    await page.viewport(1190, 1400);
    using registry = live(BOTH);
    await using screen = await render(view(done, { registry }));
    const seen = screen.getByRole("region", { name: "Live, seen from Mac B" });
    await expect.element(seen.getByText("Test of the live shop")).toBeVisible();
    await vi.waitFor(() => expect(seen.element().querySelector("img")?.src).toContain("live.png"));
    // Right under the pictures of the test.
    const above = [...screen.container.querySelectorAll("figure")].at(-2)!;
    const gap = seen.element().getBoundingClientRect().top - above.getBoundingClientRect().bottom;
    expect(gap).toBeLessThan(40);
  });

  it.each([
    ["is off", { a: "connected", b: "backoff" }, AsyncResult.success(check)],
    ["is not known here", { a: "connected" }, AsyncResult.success(check)],
    ["does not have them any more", BOTH, AsyncResult.fail(new Error("gone"))],
  ] as const)("says where the pictures are when that computer %s", async (_when, known, answer) => {
    using registry = live(known, answer);
    await using screen = await render(view(done, { registry }));
    const seen = screen.getByRole("region", { name: "Live, seen from Mac B" });
    await expect.element(seen.getByText("The pictures are on Mac B.")).toBeVisible();
    expect(seen.element().querySelector("img")).toBeNull();
  });
});

describe("a test that runs", () => {
  const running = harnessTest("fixing", {
    record: {
      readyAt: null,
      faultsFixed: 0,
      checks: testChecks("ppfwww", ["The file is accepted", "New products appear"]).map((check) =>
        check.n === 3
          ? {
              ...check,
              title: "Prices with a comma are right",
              note: "12,5 became 125,00 €. Being fixed.",
              picture: "now.png",
            }
          : check,
      ),
    },
  });

  it("shows what the agent sees and checks, and nothing to click but the picture", async () => {
    using registry = testPictureRegistry(running, PICTURES);
    await using screen = await render(view(running, { registry }));
    const { container } = screen;
    await expect
      .element(screen.getByRole("heading", { name: "I found a fault and am fixing it" }))
      .toBeVisible();
    expect(container.querySelector("header")!.textContent).toMatch(
      /Try 1 of 3 · started .+ ago2 of 6 passed$/,
    );
    expect(
      [...container.querySelectorAll("[data-harness-test-check]")].map((check) => [
        check.getAttribute("data-harness-test-check"),
        check.querySelector("p")!.firstChild!.textContent,
      ]),
    ).toEqual([
      ["passed", "The file is accepted"],
      ["passed", "New products appear"],
      ["fixing", "Prices with a comma are right"],
      ["waiting", "Check 4"],
      ["waiting", "Check 5"],
      ["waiting", "Check 6"],
    ]);
    await expect.element(screen.getByText("12,5 became 125,00 €. Being fixed.")).toBeVisible();
    await vi.waitFor(() =>
      expect(container.querySelector('[data-harness-test-picture="now.png"] img')).not.toBeNull(),
    );
    expect(container.querySelectorAll("button, a")).toHaveLength(1);
  });

  it("follows the agent: the next check, then the result", async () => {
    await using screen = await render(view(running));
    await expect.element(screen.getByRole("region", { name: "What I check" })).toBeVisible();
    await screen.rerender(view(asked));
    await expect
      .element(screen.getByRole("heading", { name: "Tested, ready for your check" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("region", { name: "What I check" }))
      .not.toBeInTheDocument();
  });
});

describe("a test that can't be shown", () => {
  it("of a newer version shows its state only, also when it asks something", async () => {
    await using screen = await render(
      view(harnessTest("ready", { question: testQuestion(), record: null })),
    );
    await expect
      .element(screen.getByText("This test was written by a newer version. Tested."))
      .toBeVisible();
    expect(screen.container.querySelectorAll("button, a")).toHaveLength(0);
  });

  it("says that it is being read, or why it was not", async () => {
    await using screen = await render(view(asked, { read: null }));
    await expect.element(screen.getByText("Reading the test…")).toBeVisible();
    await screen.rerender(view(asked, { read: null, error: "The server is away" }));
    await expect.element(screen.getByRole("alert")).toHaveTextContent("The server is away");
  });
});

describe("a test of a phone app", () => {
  const simulator = {
    platform: "ios",
    device: "4A1B2C3D-0000-4000-8000-000000000001",
    name: "iPhone 17",
    app: "com.example.shop",
  } as const;
  const inSimulator = harnessTest("ready", {
    question: testQuestion(),
    record: { address: null, simulator },
  });
  const session = { hostId: "local", deviceId: simulator.device, platform: "ios" } as DeviceSession;
  const NOT_STARTED = new DeviceOperationError({
    operation: "launch",
    reason: "command_failed",
    exitCode: 4,
    cause: "exit 4",
  });
  const devicePanel = (over: Partial<SimulatorPanel> = {}) => {
    const done: string[] = [];
    const panel: SimulatorPanel = {
      chat: { environmentId: TEST_COMPUTER, threadId: ThreadId.make("thread-test") },
      setUpFirst: () => false,
      open: (input) => {
        const only = input.virtualOnly === true ? "virtual " : "";
        done.push(`open ${only}${input.platform} ${input.deviceId} for ${input.threadId}`);
        return Promise.resolve(AsyncResult.success(session));
      },
      act: (input) => {
        done.push(`${input.type} ${"appId" in input ? input.appId : ""} on ${input.hostId}`);
        return Promise.resolve(AsyncResult.success({} as never));
      },
      show: (shown, name) => void done.push(`show ${shown.deviceId} as ${name}`),
      ...over,
    };
    return { done, panel };
  };
  const press = async (panel: SimulatorPanel | null) => {
    const screen = await render(view(inSimulator, { actions: { simulator: panel } }));
    const button = screen.getByRole("button", { name: "Open simulator" });
    if (panel !== null) await button.click();
    return Object.assign(screen, { button });
  };

  it("opens its simulator for the chat that asks, starts the app and shows it there", async () => {
    const { done, panel } = devicePanel();
    await using screen = await press(null);
    await screen.rerender(view(inSimulator, { actions: { simulator: panel } }));
    await act(() => {
      (screen.button.element() as HTMLButtonElement).click();
      (screen.button.element() as HTMLButtonElement).click();
    });
    await vi.waitFor(() =>
      expect(done).toEqual([
        `open virtual ios ${simulator.device} for thread-test`,
        "launchApp com.example.shop on local",
        `show ${simulator.device} as iPhone 17`,
      ]),
    );
    await expect.element(screen.button).toBeEnabled();
    expect(screen.container.querySelector("[role=alert]")).toBeNull();
  });

  it("does nothing itself while device support is not set up", async () => {
    const { done, panel } = devicePanel({ setUpFirst: () => true });
    await using screen = await press(panel);
    await expect.element(screen.button).toBeEnabled();
    expect(done).toEqual([]);
  });

  it("says that the simulator is gone, and keeps the pictures", async () => {
    const gone = AsyncResult.failure<DeviceSession, Error>(
      Cause.fail(new DeviceNotFoundError({ hostId: session.hostId, deviceId: session.deviceId })),
    );
    const { done, panel } = devicePanel({ open: () => Promise.resolve(gone) });
    await using screen = await press(panel);
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The simulator iPhone 17 is no longer there.");
    expect(done).toEqual([]);
    await expect.element(screen.getByText("Brand menu now")).toBeVisible();
    await expect.element(screen.button).toBeEnabled();
  });

  it("still shows the simulator when its app did not start, and says so", async () => {
    const failed = AsyncResult.failure<DeviceDetail, Error>(Cause.fail(NOT_STARTED));
    const { done, panel } = devicePanel({ act: () => Promise.resolve(failed) });
    await using screen = await press(panel);
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("The app did not start. Open it on iPhone 17.");
    expect(done.at(-1)).toBe(`show ${simulator.device} as iPhone 17`);
  });

  it("tells the chat that it leads to when the app did not start", async () => {
    let fail = () => {};
    const { panel } = devicePanel({
      act: () =>
        new Promise((resolve) => {
          fail = () => resolve(AsyncResult.failure(Cause.fail(NOT_STARTED)));
        }),
    });
    const open = page.getByRole("button", { name: "Open simulator" });
    {
      await using _tab = await render(view(inSimulator, { actions: { simulator: panel } }));
      await open.click();
    }
    await using _chat = await render(
      view(inSimulator, { place: "chat", actions: { simulator: panel } }),
    );
    await expect.element(page.getByRole("button", { name: "Starting…" })).toBeDisabled();
    await act(() => fail());
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The app did not start. Open it on iPhone 17.");
    await expect.element(open).toBeEnabled();
  });

  it("has no button without a chat to open it in", async () => {
    await using screen = await press(null);
    await expect.element(screen.getByRole("region", { name: "Your check" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Open simulator");
  });
});
