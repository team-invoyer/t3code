import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestStack } from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestLayerParams, savedPullRequestStack } from "./pullRequestStack.ts";

const stack: PullRequestStack = {
  id: "stack",
  number: 10,
  url: "https://github.com/acme/web/pull/10",
  base: "main",
  layers: [1, 2, 3].map((number) => ({
    number,
    headSha: `sha-${number}`,
    headBranch: `layer-${number}`,
    state: "open" as const,
    isDraft: false,
  })),
};
const reference = {
  projectId: ProjectId.make("project"),
  host: "github.com",
  repository: "acme/web",
  number: 2,
};
const link: ThreadPullRequestLink = {
  host: "github.com",
  repository: "acme/web",
  number: 2,
  url: "https://github.com/acme/web/pull/2",
  source: "manual",
  linkedAt: "2026-10-08T10:00:00Z",
  snapshot: {
    title: "Middle layer",
    headBranch: "layer-2",
    baseBranch: "layer-1",
    state: "open",
    isDraft: false,
    updatedAt: null,
    syncedAt: "2026-10-08T10:00:00Z",
  },
  stack: { ...stack, kind: "native" },
};

describe("stack layer navigation", () => {
  it("opens another layer without the summary of the layer it came from", () => {
    const route = {
      environmentId: "environment",
      projectId: "project",
      repository: "acme/web",
      host: "github.com",
      number: 2,
      initialSummary: { number: 2, url: "https://github.com/acme/web/pull/2" },
    };
    expect(pullRequestLayerParams(route, 3)).toEqual({
      environmentId: "environment",
      projectId: "project",
      repository: "acme/web",
      host: "github.com",
      number: 3,
    });
  });
});

describe("saved stack navigation", () => {
  it("keeps all saved layers and enriches titles without carrying action revisions", () => {
    const saved = savedPullRequestStack([link], reference);
    expect(saved?.layers).toHaveLength(3);
    expect(saved?.layers[1]).toMatchObject({ number: 2, title: "Middle layer", isDraft: false });
    expect(saved?.layers.every((layer) => layer.headSha === undefined)).toBe(true);
    expect(savedPullRequestStack([link], { ...reference, number: 3 })?.number).toBe(10);
  });
  it("never borrows membership from another host or repository", () => {
    expect(savedPullRequestStack([link], { ...reference, host: "enterprise.example" })).toBeNull();
    expect(savedPullRequestStack([link], { ...reference, repository: "other/web" })).toBeNull();
    expect(savedPullRequestStack([link], { ...reference, host: undefined })).toBeNull();
  });
  it("honors a newer removal rather than reviving an old stack", () => {
    const removed = {
      ...link,
      stack: null,
      snapshot: { ...link.snapshot!, syncedAt: "2026-10-08T11:00:00Z" },
    };
    expect(savedPullRequestStack([link, removed], reference)).toBeNull();
  });
  it("follows a newer sibling's stack when the exact link was saved before a layer was added", () => {
    const olderTwoLayers: ThreadPullRequestLink = {
      ...link,
      stack: { ...link.stack!, layers: link.stack!.layers.slice(0, 2) },
    };
    const newerSibling: ThreadPullRequestLink = {
      ...link,
      number: 1,
      snapshot: { ...link.snapshot!, syncedAt: "2026-10-08T12:00:00Z" },
    };
    expect(
      savedPullRequestStack([olderTwoLayers, newerSibling], reference)?.layers.map(
        (layer) => layer.number,
      ),
    ).toEqual([1, 2, 3]);
  });
  it("ignores dismissed tombstones so they neither revive a stack nor shadow a live link", () => {
    const dismissedWithStack: ThreadPullRequestLink = {
      ...link,
      source: "stack-dismissed",
    };
    expect(savedPullRequestStack([dismissedWithStack], reference)).toBeNull();
    const newerDismissedWithoutStack: ThreadPullRequestLink = {
      ...link,
      source: "stack-dismissed",
      linkedAt: "2026-10-08T12:00:00Z",
      snapshot: null,
      stack: null,
    };
    expect(savedPullRequestStack([link, newerDismissedWithoutStack], reference)?.number).toBe(10);
  });
});
