import { RegistryContext } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { HarnessChatStep } from "@t3tools/contracts/harnessSessions";
import type { HarnessOwnerCard } from "@t3tools/contracts/harnessWaiting";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { steadyPresses } from "~/lib/steadyPresses";
import { environmentThreadShells } from "~/state/threads";
import { makeThreadFixture } from "~/test-fixtures";

import { chatStep } from "../../../../test/chatSteps";
import { knownComputers, MAC_A, MAC_B } from "../../../../test/computers";
import { render } from "../../../../test/render";
import { chatStepsAtom } from "../steps/nextSteps";
import { actOnCardCommand, cardsOf } from "../waiting/harnessWaitingData";
import { SuggestedSessions } from "./SuggestedSessions";

type Proposal = Extract<HarnessOwnerCard["proposal"], { readonly kind: "session" }>;

const card = (
  id: string,
  proposal: Partial<Proposal> = {},
  rest: Partial<HarnessOwnerCard> = {},
): HarnessOwnerCard => ({
  id,
  threadId: "chat",
  ticketCode: "ABC-160",
  createdAt: "2026-12-29T09:00:00.000Z",
  unconfirmedAt: null,
  runId: "run-1",
  proposal: {
    kind: "session",
    title: "Speed up the seller list",
    why: "It loads in 6 seconds with 400 sellers.",
    prompt: "Load the list page by page.\n<b>bold</b> stays text.",
    place: "newTicket",
    project: { id: 1, name: "Shop" },
    repository: null,
    ...proposal,
  },
  seen: `seen ${id}`,
  startsAt: "row",
  worksOn: "shop-app",
  ...rest,
});

function setup(
  cards: ReadonlyArray<HarnessOwnerCard>,
  {
    b,
    step,
    environmentId = MAC_A,
  }: {
    readonly b?: "connected" | "backoff";
    readonly step?: HarnessChatStep["step"];
    readonly environmentId?: EnvironmentId;
  } = {},
) {
  const shell = makeThreadFixture({ id: ThreadId.make("child"), environmentId, title: "Child" });
  const registry = knownComputers({ a: "connected", ...(b === undefined ? {} : { b }) }, [
    [cardsOf(environmentId), AsyncResult.success(cards)],
    [environmentThreadShells.quietThreadShellsAtom, [shell]],
    [
      chatStepsAtom,
      new Map(
        step === undefined
          ? []
          : [
              [
                threadKey({ environmentId, threadId: ThreadId.make("child") }),
                chatStep("child", step),
              ],
            ],
      ),
    ],
    [actOnCardCommand.permissionAtom(environmentId), true],
  ] as ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]>);
  return (
    <RegistryContext value={registry}>
      <SuggestedSessions
        threadRef={{ environmentId, threadId: ThreadId.make("chat") }}
        runId="run-1"
      />
    </RegistryContext>
  );
}
const button = (name: string) => page.getByRole("button", { name, exact: true });

describe("suggested sessions in their chat", () => {
  it("stand together under the answer of their own turn", async () => {
    await using screen = await render(
      setup([
        card("s1"),
        card(
          "s2",
          { title: "Same column in print", why: "It is old", place: "ticket" },
          {
            createdAt: "2026-12-29T09:01:00.000Z",
          },
        ),
        card("other turn", { title: "Not here" }, { runId: "run-0" }),
        card("other chat", { title: "Nor here" }, { threadId: "another" }),
      ]),
    );
    await expect.element(button("Speed up the seller list")).toBeVisible();
    const text = screen.container.textContent;
    expect(text).toContain("It loads in 6 seconds with 400 sellers. New ticket in Shop.");
    expect(text).toContain("It is old. Part of ABC-160.");
    expect(text).not.toContain("here");
    expect(text.indexOf("Speed up")).toBeLessThan(text.indexOf("Same column"));
  });

  it("takes one click, however often the owner clicks, and names exactly the card they saw", async () => {
    const answer = Promise.withResolvers<null>();
    using act = vi
      .spyOn(actOnCardCommand, "run")
      .mockReturnValue(Effect.promise(() => answer.promise) as never);
    await using _screen = await render(setup([card("s1")]));
    await userEvent.dblClick(button("Start"));
    await expect.element(button("Start")).toBeDisabled();
    await expect.element(button("Dismiss")).toBeDisabled();
    answer.resolve(null);
    await expect.element(button("Start")).toBeEnabled();
    expect(act.mock.calls.map(([, target]) => target)).toEqual([
      { environmentId: MAC_A, input: { id: "s1", action: "accept", seen: "seen s1" } },
    ]);
  });

  it("takes no press that was meant for what stood there before", async () => {
    using act = vi.spyOn(actOnCardCommand, "run").mockReturnValue(Effect.succeed(null) as never);
    await using _screen = await render(setup([card("s1")]));
    await expect.element(button("Later")).toBeVisible();
    using _steady = {
      [Symbol.dispose]: () => void Object.assign(steadyPresses, { isWaiting: false }),
    };
    steadyPresses.isWaiting = true;
    for (const name of ["Dismiss", "Later", "Start"]) await userEvent.click(button(name));
    expect(act).not.toHaveBeenCalled();
  });

  it.each([{ startsAt: "view" as const }, { startsAt: undefined }])(
    "opens the whole brief first where the row may not start it: $startsAt",
    async ({ startsAt }) => {
      using act = vi.spyOn(actOnCardCommand, "run").mockReturnValue(Effect.succeed(null) as never);
      const { startsAt: _, ...other } = card("s1", {}, { worksOn: "other-app" });
      await using _screen = await render(
        setup([startsAt === undefined ? other : { ...other, startsAt }]),
      );
      await userEvent.click(button("Start"));
      const dialog = page.getByRole("dialog");
      await expect.element(dialog.getByText("other-app", { exact: true })).toBeVisible();
      await expect
        .element(dialog.getByText("Load the list page by page.", { exact: false }))
        .toBeVisible();
      expect(act).not.toHaveBeenCalled();
      await userEvent.click(dialog.getByRole("button", { name: "Start" }));
      await expect.element(dialog).not.toBeInTheDocument();
      expect(act.mock.calls.map(([, target]) => target)).toEqual([
        {
          environmentId: MAC_A,
          input: { id: "s1", action: "accept", seen: "seen s1", seenBrief: true },
        },
      ]);
    },
  );

  it("names what a screen would not draw in the brief, and says when there is no repository", async () => {
    const { worksOn: _, ...without } = card("s1", { prompt: "Load\u200b the list\u202e." });
    await using _screen = await render(setup([without]));
    await userEvent.click(button("Speed up the seller list"));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("U+200B")).toBeVisible();
    await expect.element(dialog.getByText("U+202E")).toBeVisible();
    await expect.element(dialog.getByText("No repository on this computer")).toBeVisible();
  });

  it("puts aside until nine in the morning", async () => {
    using act = vi.spyOn(actOnCardCommand, "run").mockReturnValue(Effect.succeed(null) as never);
    await using _screen = await render(setup([card("s1")]));
    await userEvent.click(button("Later"));
    const [, target] = act.mock.calls[0]! as unknown as [
      unknown,
      { readonly input: { readonly action: string; readonly until: string } },
    ];
    expect(target.input.action).toBe("later");
    const until = new Date(target.input.until);
    expect([until.getHours(), until.getMinutes()]).toEqual([9, 0]);
  });

  it("shows the whole brief as plain text behind the title", async () => {
    await using _screen = await render(setup([card("s1")]));
    await userEvent.click(button("Speed up the seller list"));
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByText("<b>bold</b> stays text.", { exact: false }))
      .toBeVisible();
    expect(dialog.element().querySelector("b")).toBeNull();
    await expect.element(dialog.getByRole("button", { name: "Start" })).toBeVisible();
  });

  it("names its computer once there are several, and waits while that one is off", async () => {
    await using screen = await render(setup([card("s1")], { b: "backoff", environmentId: MAC_B }));
    await expect.element(button("Start")).toBeDisabled();
    expect(screen.container.textContent).toContain("New ticket in Shop, on Mac B.");
  });

  it("put aside keeps Start and Dismiss, and says so", async () => {
    await using screen = await render(
      setup([card("s1", {}, { asideUntil: "2099-01-01T07:00:00.000Z" })]),
    );
    await expect.element(button("Start")).toBeVisible();
    expect(button("Later").query()).toBeNull();
    expect(screen.container.textContent).toContain("put aside until the morning");
  });

  it("started is one line that leads to its chat", async () => {
    const started = card("s1", {}, { started: { code: "ABC-171", threadId: "child" } });
    await using screen = await render(setup([started], { step: { kind: "working", plan: null } }));
    await expect.element(page.getByText("Started, working")).toBeVisible();
    expect(screen.container.textContent).toContain("ABC-171");
    expect(page.getByRole("button").query()).toBeNull();
    await userEvent.click(page.getByRole("link", { name: "Open" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe(`/${MAC_A}/child`));
  });

  it("a ticket whose chat did not open offers the ticket and no second start", async () => {
    await using screen = await render(
      setup([card("s1", {}, { started: { code: "ABC-171", threadId: null } })]),
    );
    await expect
      .element(page.getByText("ABC-171 is made, but its chat did not open."))
      .toBeVisible();
    expect(button("Start").query()).toBeNull();
    await userEvent.click(page.getByRole("link", { name: "Open ticket" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/tickets/ABC-171"));
  });

  it("says when Invoyer did not confirm the ticket", async () => {
    await using screen = await render(
      setup([card("s1", {}, { unconfirmedAt: "2026-12-29T09:05:00.000Z" })]),
    );
    await expect.element(button("Start")).toBeVisible();
    expect(screen.container.textContent).toContain("Check Invoyer first.");
  });
});
