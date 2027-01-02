import { createFileRoute } from "@tanstack/react-router";

// _chat owns ChatView; omitting component avoids fetching an empty code-split chunk on entry.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  // The tab a Resolver session opens on, for links into its testing run or interview.
  validateSearch: (search: Record<string, unknown>): { sessionTab?: "testing" | "interview" } =>
    search.sessionTab === "testing" || search.sessionTab === "interview"
      ? { sessionTab: search.sessionTab }
      : // The name of the Testing tab in older links.
        search.sessionTab === "smoke"
        ? { sessionTab: "testing" }
        : {},
});
