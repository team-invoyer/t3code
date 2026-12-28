import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";

import { archivedThreads, excerptOf, searchHits } from "./harnessSearch";

const link = (tracker: string, key: string, title: string) =>
  ({ tracker, key, displayKey: tracker === "github" ? `#${key}` : key, title }) as ThreadIssueLink;
const shell = (
  id: string,
  title: string,
  archivedAt: string | null,
  code: string | null,
  ...before: ReadonlyArray<ThreadIssueLink>
) => ({
  ...makeThreadFixture({ id: ThreadId.make(id), title }),
  archivedAt,
  issues: code === null ? before : [...before, link("invoyer", code, `${code} task`)],
});

const SHELLS = [
  shell("live", "KAS-042 coordinator", null, "KAS-042"),
  shell("old", "Widget embed", "2026-12-12T10:00:00.000Z", "BRC-2497"),
  shell("loose", "Scratch notes", "2026-12-10T10:00:00.000Z", null),
];

describe("Resolver search and archive", () => {
  it("lists archived sessions with their task", () => {
    expect(archivedThreads(SHELLS)).toEqual([
      {
        threadId: "old",
        title: "Widget embed",
        ticketCode: "BRC-2497",
        ticketTitle: "BRC-2497 task",
        archivedAt: "2026-12-12T10:00:00.000Z",
      },
      {
        threadId: "loose",
        title: "Scratch notes",
        ticketCode: null,
        ticketTitle: null,
        archivedAt: "2026-12-10T10:00:00.000Z",
      },
    ]);
  });

  it("takes only the Invoyer link as the ticket, and still finds a session by its GitHub issue", () => {
    const issue = link("github", "14", "Cart loses items");
    const at = "2026-12-12T10:00:00.000Z";
    const shells = [
      shell("both", "Cart", at, "KAS-050-2", issue),
      shell("github", "Notes", at, null, issue),
    ];
    expect(
      archivedThreads(shells).map((thread) => [
        thread.threadId,
        thread.ticketCode,
        thread.ticketTitle,
      ]),
    ).toEqual([
      ["both", "KAS-050-2", "KAS-050-2 task"],
      ["github", null, null],
    ]);
    const found = (query: string, ticketCodes: ReadonlyArray<string> = []) =>
      searchHits({ query, matches: [], shells, ticketCodes }).map((hit) => [
        hit.threadId,
        hit.ticketCode,
      ]);
    const all = [
      ["both", "KAS-050-2"],
      ["github", ""],
    ];
    expect(found("#14")).toEqual(all);
    expect(found("loses items")).toEqual(all);
    expect(found("kas-050")).toEqual([["both", "KAS-050-2"]]);
    expect(found("nothing", ["KAS-050-2"])).toEqual([["both", "KAS-050-2"]]);
  });

  it("lists an archived session without a ticket, but none of its helpers", () => {
    const at = "2026-12-12T10:00:00.000Z";
    const child = (
      id: string,
      lineage: Partial<EnvironmentThreadShell["lineage"]>,
      creationSource: "mcp" | "provider" | "web",
    ) => {
      const thread = shell(id, id, at, null);
      return {
        ...thread,
        lineage: { ...thread.lineage, parentThreadId: ThreadId.make("root"), ...lineage },
        source: { ...thread.source, creationSource },
      };
    };
    const shells = [
      shell("root", "Notes", at, null),
      shell("github-only", "Cart", at, null, link("github", "14", "Cart loses items")),
      child("sub-session", { relationshipToParent: "subagent" }, "mcp"),
      child("claude-subagent", { relationshipToParent: "subagent" }, "provider"),
      child("side-chat", { relationshipToParent: "fork", sideChat: true }, "web"),
      child("workflow-step", { relationshipToParent: "subagent", workflowStep: true }, "mcp"),
    ];
    expect(archivedThreads(shells).map((thread) => [thread.threadId, thread.ticketCode])).toEqual([
      ["root", null],
      ["github-only", null],
      ["sub-session", null],
    ]);
  });

  it("puts message matches first, then sessions whose task Invoyer matched", () => {
    const hits = searchHits({
      query: "lessons",
      matches: [
        {
          threadId: ThreadId.make("live"),
          projectId: ProjectId.make("p"),
          source: "assistant",
          snippet: "syncs Lessons on save",
          messageCreatedAt: null,
          hits: 3,
        },
      ],
      shells: SHELLS,
      ticketCodes: ["BRC-2497"],
    });
    expect(hits).toEqual([
      {
        threadId: "live",
        title: "KAS-042 coordinator",
        ticketCode: "KAS-042",
        archived: false,
        matches: 3,
        excerpt: { before: "syncs ", match: "Lessons", after: " on save" },
      },
      {
        threadId: "old",
        title: "Widget embed",
        ticketCode: "BRC-2497",
        archived: true,
        matches: 1,
        excerpt: null,
      },
    ]);
    expect(excerptOf("no hit here", "zz")).toEqual({ before: "no hit here", match: "", after: "" });
  });
});
