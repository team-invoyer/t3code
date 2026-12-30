import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

import {
  selectWorkspaceDetail,
  workspaceDetailRouter,
} from "../layout/workspace/workspace-detail-selection";
import { newSessionLinkState, withNewSession } from "./newSessionRoute";

const require = NodeModule.createRequire(import.meta.url);
const requireFromNative = NodeModule.createRequire(
  require.resolve("@react-navigation/native/package.json"),
);
const requireFromCore = NodeModule.createRequire(
  requireFromNative.resolve("@react-navigation/core/package.json"),
);
const { CommonActions, StackActions, StackRouter } = requireFromCore(
  "@react-navigation/routers",
) as Pick<
  typeof import("@react-navigation/native"),
  "CommonActions" | "StackActions" | "StackRouter"
>;

const base = StackRouter({});
const router = { ...base, ...withNewSession(workspaceDetailRouter)(base) };
const options = {
  routeNames: ["Home", "Thread", "NewTaskProject", "AddProject", "HarnessNewSession"],
  routeParamList: {},
  routeGetIdList: {},
};
type Action = Parameters<typeof base.getStateForAction>[1];

const thread = { name: "Thread", params: { environmentId: "env", threadId: "a" } } as const;
const draft = { name: "Thread", params: { draft: { projectId: "p" } } } as const;
const asAction = (action: unknown) => action as Action;

/** The screens after these actions, one after the other. */
function screens(...actions: ReadonlyArray<Action>) {
  let state = base.getInitialState(options);
  for (const action of actions) {
    const next = router.getStateForAction(state, action, options);
    if (!next) throw new Error(`Router rejected ${action.type}`);
    state = base.getRehydratedState(next, options);
  }
  return state.routes.slice(0, state.index + 1).map(({ name }) => name);
}
const openThread = asAction(selectWorkspaceDetail(thread));

describe("withNewSession", () => {
  it.each([
    ["selecting a draft", asAction(selectWorkspaceDetail(draft))],
    ["pushing a draft", asAction(StackActions.push(draft.name, draft.params))],
    ["the project chooser", asAction(CommonActions.navigate("NewTaskProject"))],
  ])("opens the sheet over the open chat for %s", (_, action) => {
    expect(screens(openThread, action)).toEqual(["Home", "Thread", "HarnessNewSession"]);
    expect(screens(openThread, action, action)).toEqual(["Home", "Thread", "HarnessNewSession"]);
  });

  // A deleted chat replaces itself with a draft each time it is in front.
  it("takes away the page that replaces itself with a draft", () => {
    expect(screens(openThread, asAction(StackActions.replace(draft.name, draft.params)))).toEqual([
      "Home",
      "HarnessNewSession",
    ]);
  });

  it("leaves chats and other pages alone", () => {
    expect(screens(openThread)).toEqual(["Home", "Thread"]);
    expect(screens(asAction(StackActions.push(thread.name, thread.params)))).toEqual([
      "Home",
      "Thread",
    ]);
    expect(screens(asAction(StackActions.push("AddProject")))).toEqual(["Home", "AddProject"]);
  });
});

describe("newSessionLinkState", () => {
  const linked = { routes: [{ name: "Home" }, { name: "NewTaskProject" }] };

  it.each(["/new", "new?prompt=Fix%20it", "/new/project", "/new/draft", "/new/draft/files/a.ts"])(
    "opens the sheet for %s and leaves the link's own text out",
    (path) => {
      expect(newSessionLinkState(linked, path)).toEqual({
        index: 1,
        routes: [{ name: "Home" }, { name: "HarnessNewSession" }],
      });
    },
  );

  it.each(["/threads/env/new", "/new/add-project", "/newer", ""])("leaves %s alone", (path) => {
    expect(newSessionLinkState(linked, path)).toBe(linked);
  });
});
