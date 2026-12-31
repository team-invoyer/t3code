import {
  HARNESS_PROJECT_WS_METHODS,
  HarnessProjectError,
  HarnessProjectRpcs,
} from "@t3tools/contracts/harnessProjects";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { TicketError } from "@t3tools/contracts/tickets";
import * as Effect from "effect/Effect";

import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { ProjectFolders } from "./ProjectFolders.ts";

const fromTicketError = (operation: string) => (error: TicketError) =>
  new HarnessProjectError({
    operation,
    reason: error.reason === "not-found" ? "not-found" : "unexpected",
    detail: error.detail,
  });

/** Project names come from Invoyer here; a client only picks one of the folders the server offers. */
export const harnessProjectRpcHandlers = (session: {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) =>
  HarnessProjectRpcs.toLayer(
    Effect.gen(function* () {
      const folders = yield* ProjectFolders;
      const tickets = yield* TicketService;
      const invoyerProjects = (operation: string) =>
        tickets.projects().pipe(Effect.mapError(fromTicketError(operation)));
      return HarnessProjectRpcs.of({
        [HARNESS_PROJECT_WS_METHODS.list]: () =>
          invoyerProjects("list").pipe(Effect.flatMap(folders.list)),
        [HARNESS_PROJECT_WS_METHODS.link]: ({ invoyerProjectId, folder }) =>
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
                : folders.link(project, folder);
            }),
          ),
        [HARNESS_PROJECT_WS_METHODS.unlink]: ({ invoyerProjectId }) =>
          folders.unlink(invoyerProjectId),
        [HARNESS_PROJECT_WS_METHODS.setRoot]: ({ root }) =>
          folders.setRoot(root).pipe(Effect.map((resolved) => ({ root: resolved }))),
        [HARNESS_PROJECT_WS_METHODS.addRepository]: (input) =>
          folders.addRepository(mintOwnerConfirmation(session), input),
      });
    }),
  );
