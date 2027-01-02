import type {
  NavigationAction,
  NavigationState,
  ParamListBase,
  PartialState,
  Router,
  StackNavigationState,
} from "@react-navigation/native";

import type { SelectWorkspaceDetailAction } from "../layout/workspace/workspace-detail-selection";
import { isDraftThreadRoute } from "../threads/thread-route-state";

const NEW_SESSION_ROUTE = "HarnessNewSession";

type StackRouterOverride = <Action extends NavigationAction>(
  original: Router<StackNavigationState<ParamListBase>, Action>,
) => Partial<Router<StackNavigationState<ParamListBase>, Action>>;

/** The route an action opens; undefined for actions that open none. */
function openedRoute(action: NavigationAction) {
  switch (action.type) {
    case "SELECT_WORKSPACE_DETAIL":
      return (action as unknown as SelectWorkspaceDetailAction).payload.detail;
    case "NAVIGATE":
    case "PUSH":
    case "REPLACE":
      return action.payload as { readonly name: string; readonly params?: object };
    default:
      return undefined;
  }
}

/**
 * The server refuses a chat without a ticket code, so the new-chat draft can't be sent. Every way
 * into it or its project chooser opens New session instead, whichever screen it comes from.
 */
export function withNewSession(override: StackRouterOverride): StackRouterOverride {
  return (original) => {
    const overrides = override(original);
    return {
      ...overrides,
      getStateForAction(state, action, options) {
        const opened = openedRoute(action);
        if (opened?.name !== "NewTaskProject" && !isDraftThreadRoute(opened)) {
          return (overrides.getStateForAction ?? original.getStateForAction)(
            state,
            action,
            options,
          );
        }
        // A page that replaces itself, such as a deleted chat, would do it again under the sheet.
        const kept =
          action.type === "REPLACE" && state.index > 0
            ? { ...state, index: state.index - 1, routes: state.routes.slice(0, state.index) }
            : state;
        const open = { type: "NAVIGATE", payload: { name: NEW_SESSION_ROUTE } };
        return original.getStateForAction(kept, open as unknown as typeof action, options);
      },
    };
  };
}

/** A link to the new-chat draft or one of its pages opens New session, without the link's text. */
export function newSessionLinkState(
  state: PartialState<NavigationState> | undefined,
  path: string,
): PartialState<NavigationState> | undefined {
  return /^\/*new(?:\/(?:project|draft)(?:\/.*)?)?\/*$/.test(path.split(/[?#]/)[0]!)
    ? { index: 1, routes: [{ name: "Home" }, { name: NEW_SESSION_ROUTE }] }
    : state;
}
