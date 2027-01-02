import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// The T3 side of project folders: a linked folder is a T3 project's workspace root. The
// coordinator implements this with the orchestration dispatch and thread services when wiring.

export class ProjectWorkspacesError extends Schema.TaggedError<ProjectWorkspacesError>()(
  "ProjectWorkspacesError",
  { operation: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Project workspace ${this.operation} failed: ${this.detail}.`;
  }
}

type Run<A = void> = Effect.Effect<A, ProjectWorkspacesError>;

export class ProjectWorkspaces extends Context.Service<
  ProjectWorkspaces,
  {
    /** The T3 project rooted at `folder`, created with `title` if there is none. */
    readonly ensureProject: (input: { readonly folder: string; readonly title: string }) => Run;
    readonly runningSessions: (folder: string) => Run<number>;
    /** Every T3 project's root folder and title. */
    readonly projectFolders: () => Run<
      ReadonlyArray<{ readonly folder: string; readonly title: string }>
    >;
    /**
     * Ends the Claude processes of the project's idle chats, its sub-sessions included: Claude's
     * sandbox is set as a process starts, and each goes on in a new one with its next message.
     * False when one of them is at work; when that shows at once, none is ended.
     */
    readonly endIdleChats: (folder: string) => Run<boolean>;
    /** Stops every running session in `folder`; returns how many it stopped. */
    readonly stopSessions: (folder: string) => Run<number>;
  }
>()("t3/harness/projects/ProjectWorkspaces") {}
