import { createFileRoute } from "@tanstack/react-router";

// _chat owns ChatView; omitting component avoids fetching an empty code-split chunk on entry.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  // The tab a Resolver session opens on, for links into its testing run or interview.
  validateSearch: (search: Record<string, unknown>): { sessionTab?: "smoke" | "interview" } =>
    search.sessionTab === "smoke" || search.sessionTab === "interview"
      ? { sessionTab: search.sessionTab }
      : {},
});
