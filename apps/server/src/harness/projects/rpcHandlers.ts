import {
  HARNESS_PROJECT_WS_METHODS,
  HarnessProjectError,
  HarnessProjectRpcs,
} from "@t3tools/contracts/harnessProjects";
import type { TicketError } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";

import { TicketService } from "../tickets/TicketService.ts";
import { ProjectFolders } from "./ProjectFolders.ts";

const fromTicketError = (operation: string) => (error: TicketError) =>
  new HarnessProjectError({
    operation,
    reason: error.reason === "not-found" ? "not-found" : "unexpected",
    detail: error.detail,
  });

/** Project names come from Invoyer here, never from the client, so no client names a folder. */
export const harnessProjectRpcHandlers = HarnessProjectRpcs.toLayer(
  Effect.gen(function* () {
    const folders = yield* ProjectFolders;
    const tickets = yield* TicketService;
    const invoyerProjects = (operation: string) =>
      tickets.projects().pipe(Effect.mapError(fromTicketError(operation)));
    return HarnessProjectRpcs.of({
      [HARNESS_PROJECT_WS_METHODS.list]: () =>
        invoyerProjects("list").pipe(Effect.flatMap(folders.list)),
      [HARNESS_PROJECT_WS_METHODS.link]: ({ invoyerProjectId }) =>
        invoyerProjects("link").pipe(
          Effect.flatMap((projects) => {
            const project = projects.find((entry) => entry.id === invoyerProjectId);
            return project === undefined
              ? Effect.fail(
                  new HarnessProjectError({
                    operation: "link",
                    reason: "not-found",
                    detail: `Invoyer has no project ${invoyerProjectId}.`,
                  }),
                )
              : folders.link(project);
          }),
        ),
      [HARNESS_PROJECT_WS_METHODS.unlink]: ({ invoyerProjectId }) =>
        folders.unlink(invoyerProjectId),
      [HARNESS_PROJECT_WS_METHODS.setRoot]: ({ root }) =>
        folders.setRoot(root).pipe(Effect.map((resolved) => ({ root: resolved }))),
    });
  }),
);
