import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { CLIENT_GUARDED_RPC_SCOPES } from "@t3tools/contracts/clientRpcPermissions";
import { HARNESS_PROJECT_WS_METHODS } from "@t3tools/contracts/harnessProjects";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { layer as foldersLayer, ProjectFolders } from "./ProjectFolders.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { TicketService } from "../tickets/TicketService.ts";
import * as KnownRepositories from "./KnownRepositories.ts";
import { ProjectWorkspaces } from "./ProjectWorkspaces.ts";
import { pickFolderName, projectSlug, slugVariants } from "./slug.ts";

describe("projectSlug", () => {
  it("makes lowercase kebab-case and folds Lithuanian letters", () => {
    assert.strictEqual(projectSlug("Abacus"), "abacus");
    assert.strictEqual(projectSlug("  Garden Booking  "), "garden-booking");
    assert.strictEqual(
      projectSlug("Ąžuolų Čiužinių Šėtra – Įėjimas Ūkis"),
      "azuolu-ciuziniu-setra-iejimas-ukis",
    );
    assert.strictEqual(projectSlug("ĄČĘĖĮŠŲŪŽ ąčęėįšųūž"), "aceeisuuz-aceeisuuz");
    assert.strictEqual(projectSlug("A/B testing & v2.0"), "a-b-testing-v2-0");
    assert.strictEqual(projectSlug("../../etc"), "etc");
    assert.strictEqual(projectSlug("..."), "");
  });

  it("offers name variants without dropping hyphen parts or leaving the folder", () => {
    assert.deepStrictEqual(slugVariants("Abacus.lt"), ["abacus-lt", "abacus", "abacus.lt"]);
    assert.deepStrictEqual(slugVariants("opal-queue.me"), [
      "opal-queue-me",
      "opal-queue",
      "opal-queue.me",
    ]);
    assert.deepStrictEqual(slugVariants("DEF API"), ["def-api"]);
    assert.deepStrictEqual(slugVariants(".."), []);
    assert.deepStrictEqual(slugVariants("a/b"), ["a-b"]);
    assert.deepStrictEqual(slugVariants(".config"), ["config"]);
  });

  it("adds -2, -3 on a clash", () => {
    const taken = new Set(["abacus", "abacus-2"]);
    assert.strictEqual(
      pickFolderName("abacus", (name) => taken.has(name)),
      "abacus-3",
    );
    assert.strictEqual(
      pickFolderName("def", (name) => taken.has(name)),
      "def",
    );
  });
});

const fakeWorkspaces = () => {
  const running = new Map<string, number>();
  const ensured: Array<{ folder: string; title: string }> = [];
  const stopped: Array<string> = [];
  const t3: Array<{ folder: string; title: string }> = [];
  const chats = { areIdle: true, ended: [] as Array<string> };
  const service = ProjectWorkspaces.of({
    // Like the real service: a linked folder also becomes a T3 project.
    ensureProject: (input) =>
      Effect.sync(() => {
        ensured.push(input);
        if (!t3.some((entry) => entry.folder === input.folder)) t3.push(input);
      }),
    projectFolders: () => Effect.sync(() => [...t3]),
    runningSessions: (folder) => Effect.sync(() => running.get(folder) ?? 0),
    endIdleChats: (folder) =>
      Effect.sync(() => {
        if (chats.areIdle) chats.ended.push(folder);
        return chats.areIdle;
      }),
    stopSessions: (folder) =>
      Effect.sync(() => {
        stopped.push(folder);
        const count = running.get(folder) ?? 0;
        running.delete(folder);
        return count;
      }),
  });
  return { running, ensured, stopped, t3, chats, service };
};

const setupWith = Effect.fnUntraced(function* (
  repositories: Readonly<Record<number, ReadonlyArray<string>>>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "harness-projects-home-" });
  const workspaces = fakeWorkspaces();
  const folders = yield* ProjectFolders.pipe(
    Effect.provide(
      foldersLayer.pipe(
        Layer.provide(KnownRepositories.layer),
        Layer.provide(Layer.succeed(ProjectStoreV2, { list: () => Effect.succeed([]) } as never)),
        Layer.provide(Layer.succeed(ProjectWorkspaces, workspaces.service)),
        Layer.provide(
          Layer.succeed(TicketService, {
            repositories: (id) => Effect.succeed(repositories[id] ?? []),
          } as Partial<TicketService["Service"]> as TicketService["Service"]),
        ),
        Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "harness-projects-" })),
      ),
    ),
  );
  return { fileSystem, path, home, root: path.join(home, "Code"), workspaces, folders };
});
const setup = setupWith({});

const it_ = it.layer(NodeServices.layer);

it_("ProjectFolders", (it) => {
  it.effect("defaults the root to ~/Code and creates a missing folder on link", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders, workspaces } = yield* setup;
      assert.strictEqual(yield* folders.root(), root);
      const row = yield* folders.link({ id: 1, name: "Abacus" });
      assert.strictEqual(row.folder, path.join(root, "abacus"));
      assert.isTrue(yield* fileSystem.exists(row.folder));
      assert.strictEqual(yield* folders.folderFor(1), row.folder);
      assert.deepStrictEqual(workspaces.ensured, [{ folder: row.folder, title: "Abacus" }]);
      assert.strictEqual(yield* folders.folderFor(2), null);
    }).pipe(Effect.scoped),
  );

  it.effect("only the owner adds a new repository, and only to a linked project", () =>
    Effect.gen(function* () {
      const { fileSystem, path, folders, workspaces } = yield* setup;
      const owner = mintOwnerConfirmation({ sessionId: "client", scopes: [AuthAccessWriteScope] });
      const { folder } = yield* folders.link({ id: 1, name: "Shop" });
      const rows = Effect.map(folders.list([{ id: 1, name: "Shop" }]), ({ projects }) => projects);
      assert.notProperty((yield* rows)[0], "repositories");
      const api = path.join(folder, "api");
      yield* fileSystem.makeDirectory(path.join(api, ".git", "objects"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(api, ".git", "HEAD"), "ref: refs/heads/main\n");
      const shown = { name: "api", folder: api, remote: null };
      assert.deepStrictEqual((yield* rows)[0]!.repositories, [{ ...shown, known: false }]);
      const refused = (by: typeof owner, invoyerProjectId: number, over: Partial<typeof shown>) =>
        folders.addRepository(by, { invoyerProjectId, ...shown, ...over }).pipe(
          Effect.flip,
          Effect.map(({ reason }) => reason),
        );
      // An app offers no button that the server would refuse.
      const guarded = CLIENT_GUARDED_RPC_SCOPES[HARNESS_PROJECT_WS_METHODS.addRepository];
      assert.strictEqual(guarded, AuthAccessWriteScope);
      const reader = mintOwnerConfirmation({ sessionId: "client", scopes: [] });
      const forged = { _tag: "OwnerConfirmation", sessionId: "client" } as const;
      assert.strictEqual(yield* refused(reader, 1, {}), "owner-confirmation-required");
      assert.strictEqual(yield* refused(forged, 1, {}), "owner-confirmation-required");
      assert.strictEqual(yield* refused(owner, 2, {}), "not-linked");
      assert.strictEqual(yield* refused(owner, 1, { name: "web" }), "invalid");
      workspaces.chats.areIdle = false;
      assert.strictEqual(yield* refused(owner, 1, {}), "invalid");
      assert.deepStrictEqual((yield* rows)[0]!.repositories, [{ ...shown, known: false }]);
      assert.deepStrictEqual(workspaces.chats.ended, []);
      workspaces.chats.areIdle = true;
      assert.deepStrictEqual(
        yield* folders.addRepository(owner, { invoyerProjectId: 1, ...shown }),
        { repositories: [{ ...shown, known: true }] },
      );
      assert.deepStrictEqual(workspaces.chats.ended, [folder]);
    }).pipe(Effect.scoped),
  );

  it.effect("what a folder holds when the owner links it counts", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      const git = path.join(root, "shop", "api", ".git");
      yield* fileSystem.makeDirectory(path.join(git, "objects"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(git, "HEAD"), "ref: refs/heads/main\n");
      yield* folders.link({ id: 1, name: "Shop" });
      const [row] = (yield* folders.list([{ id: 1, name: "Shop" }])).projects;
      assert.deepStrictEqual(
        row?.repositories?.map(({ name, known }) => [name, known]),
        [["api", true]],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("gives a name another project holds -2, even after that project is unlinked", () =>
    Effect.gen(function* () {
      const { path, root, folders } = yield* setup;
      const first = yield* folders.link({ id: 1, name: "Abacus" });
      const second = yield* folders.link({ id: 2, name: "abacus" });
      yield* folders.unlink(1);
      const third = yield* folders.link({ id: 3, name: "ABACUS" });
      assert.strictEqual(first.folder, path.join(root, "abacus"));
      assert.strictEqual(second.folder, path.join(root, "abacus-2"));
      assert.strictEqual(third.folder, path.join(root, "abacus-3"));
    }).pipe(Effect.scoped),
  );

  it.effect("adopts an existing folder of exactly that name no project holds", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      yield* fileSystem.makeDirectory(path.join(root, "def"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(root, "def", "keep.txt"), "work");
      yield* fileSystem.makeDirectory(path.join(root, "Lakeside-Site"));
      const def = yield* folders.link({ id: 1, name: "DEF" });
      const site = yield* folders.link({ id: 2, name: "Lakeside site" });
      assert.strictEqual(def.folder, path.join(root, "def"));
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(def.folder, "keep.txt")),
        "work",
      );
      assert.strictEqual(site.folder, path.join(root, "Lakeside-Site"));
      assert.strictEqual((yield* folders.link({ id: 3, name: "def" })).folder, `${def.folder}-2`);
    }).pipe(Effect.scoped),
  );

  it.effect("never adopts a file or a symlink leading out of the root", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders } = yield* setup;
      const outside = path.join(home, "elsewhere");
      yield* fileSystem.makeDirectory(outside);
      yield* fileSystem.makeDirectory(root);
      yield* fileSystem.writeFileString(path.join(root, "def"), "a file");
      yield* fileSystem.symlink(outside, path.join(root, "abacus"));
      assert.strictEqual(
        (yield* folders.link({ id: 1, name: "DEF" })).folder,
        path.join(root, "def-2"),
      );
      assert.strictEqual(
        (yield* folders.link({ id: 2, name: "Abacus" })).folder,
        path.join(root, "abacus-2"),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reuses the project's own folder on a second link, recreating it if deleted", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      const first = yield* folders.link({ id: 1, name: "Abacus" });
      yield* fileSystem.writeFileString(path.join(first.folder, "keep.txt"), "work");
      const again = yield* folders.link({ id: 1, name: "Abacus" });
      assert.strictEqual(again.folder, first.folder);
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(first.folder, "keep.txt")),
        "work",
      );
      yield* fileSystem.remove(first.folder, { recursive: true });
      const recreated = yield* folders.link({ id: 1, name: "Abacus" });
      assert.strictEqual(recreated.folder, path.join(root, "abacus"));
      assert.isTrue(yield* fileSystem.exists(recreated.folder));
    }).pipe(Effect.scoped),
  );

  it.effect("unlink stops the folder's sessions and keeps the folder; relink reuses it", () =>
    Effect.gen(function* () {
      const { fileSystem, folders, workspaces } = yield* setup;
      const row = yield* folders.link({ id: 1, name: "DEF" });
      workspaces.running.set(row.folder, 2);
      const listed = yield* folders.list([{ id: 1, name: "DEF" }]);
      assert.strictEqual(listed.projects[0]!.runningSessions, 2);

      assert.deepStrictEqual(yield* folders.unlink(1), { stoppedSessions: 2 });
      assert.deepStrictEqual(workspaces.stopped, [row.folder]);
      assert.isTrue(yield* fileSystem.exists(row.folder));
      assert.strictEqual(yield* folders.folderFor(1), null);
      const error = yield* Effect.flip(folders.unlink(1));
      assert.strictEqual(error.reason, "not-linked");

      assert.strictEqual((yield* folders.link({ id: 1, name: "DEF" })).folder, row.folder);
    }).pipe(Effect.scoped),
  );

  it.effect("changing the root moves no folder; new links go under the new root", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, folders } = yield* setup;
      const old = yield* folders.link({ id: 1, name: "Abacus" });
      const newRoot = yield* folders.setRoot("~/Projects");
      assert.strictEqual(newRoot, path.join(home, "Projects"));
      assert.strictEqual(yield* folders.folderFor(1), old.folder);
      assert.isTrue(yield* fileSystem.exists(old.folder));
      const next = yield* folders.link({ id: 2, name: "Invoyer" });
      assert.strictEqual(next.folder, path.join(newRoot, "invoyer"));
      const listed = yield* folders.list([
        { id: 1, name: "Abacus" },
        { id: 2, name: "Invoyer" },
        { id: 3, name: "Garden Booking" },
      ]);
      assert.deepStrictEqual(
        listed.projects.map((row) => [row.folder, row.linked]),
        [
          [old.folder, true],
          [next.folder, true],
          [path.join(newRoot, "garden-booking"), false],
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses relative or / roots and names with no folder name; traversal stays inside the root",
    () =>
      Effect.gen(function* () {
        const { path, root, folders } = yield* setup;
        for (const bad of ["Code", "../Code", "/", ""]) {
          assert.strictEqual((yield* Effect.flip(folders.setRoot(bad))).reason, "invalid");
        }
        assert.strictEqual(
          (yield* Effect.flip(folders.link({ id: 9, name: "../.." }))).reason,
          "invalid",
        );
        assert.strictEqual(yield* folders.folderFor(9), null);
        const escaped = yield* folders.link({ id: 10, name: "../../etc" });
        const absolute = yield* folders.link({ id: 11, name: "/etc/passwd" });
        assert.strictEqual(escaped.folder, path.join(root, "etc"));
        assert.strictEqual(absolute.folder, path.join(root, "etc-passwd"));
      }).pipe(Effect.scoped),
  );
  it.effect("offers matching repo folders, existing, before a generated one", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders, workspaces } = yield* setup;
      yield* fileSystem.makeDirectory(path.join(root, "abacus"), { recursive: true });
      yield* fileSystem.makeDirectory(path.join(root, "opal-queue.me"));
      const def = path.join(home, "elsewhere", "def");
      yield* fileSystem.makeDirectory(def, { recursive: true });
      workspaces.t3.push({ folder: def, title: "DEF" });
      const listed = yield* folders.list([
        { id: 1, name: "Abacus.lt" },
        { id: 2, name: "opal-queue.me" },
        { id: 3, name: "DEF" },
        { id: 4, name: "Garden Booking" },
        { id: 5, name: "DEF API" },
      ]);
      assert.deepStrictEqual(
        listed.projects.map((row) => [row.folder, row.choices]),
        [
          [path.join(root, "abacus"), [{ folder: path.join(root, "abacus"), existing: true }]],
          [
            path.join(root, "opal-queue.me"),
            [{ folder: path.join(root, "opal-queue.me"), existing: true }],
          ],
          [def, [{ folder: def, existing: true }]],
          [
            path.join(root, "garden-booking"),
            [{ folder: path.join(root, "garden-booking"), existing: false }],
          ],
          [path.join(root, "def-api"), [{ folder: path.join(root, "def-api"), existing: false }]],
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("proposes the folder that holds the project's repository, whatever its name", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setupWith({
        1: ["https://github.com/owner/acme-soft.git"],
        2: ["https://github.com/owner/shop.git"],
        3: ["https://github.com/owner/main.git", "https://github.com/owner/garden.git"],
        4: ["https://github.com/owner/elsewhere.git"],
      });
      const holds = Effect.fnUntraced(function* (name: string, remote: string) {
        const git = path.join(root, name, ".git");
        yield* fileSystem.makeDirectory(git, { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(git, "config"),
          `[remote "origin"]\n\turl = ${remote}\n`,
        );
      });
      yield* holds("acme-soft", "git@github.com:Owner/Acme-Soft.git");
      yield* holds("a-copy", "https://github.com/owner/shop");
      yield* holds("shop", "ssh://git@github.com/owner/shop.git");
      yield* holds("lakeside", "https://someone@GitHub.com/owner/shop.git/");
      yield* holds("garden", "https://github.com/owner/garden");
      yield* holds("old", "https://github.com/owner/main");
      yield* fileSystem.makeDirectory(path.join(root, "acme-soft", ".git", "worktrees", "acme"), {
        recursive: true,
      });
      yield* fileSystem.makeDirectory(path.join(root, "wt"));
      yield* fileSystem.writeFileString(
        path.join(root, "wt", ".git"),
        `gitdir: ${path.join(root, "acme-soft", ".git", "worktrees", "acme")}\n`,
      );
      yield* fileSystem.symlink(path.join(root, "acme-soft"), path.join(root, "a-link"));
      const projects = [
        { id: 1, name: "Acme" },
        { id: 2, name: "Lakeside" },
        { id: 3, name: "Garden" },
        { id: 4, name: "Nowhere" },
      ];
      const offered = (yield* folders.list(projects)).projects.map(({ choices }) =>
        choices.map(({ folder }) => path.basename(folder)),
      );
      assert.deepStrictEqual(offered, [
        ["acme-soft"],
        ["lakeside", "shop", "a-copy"],
        ["old", "garden"],
        ["nowhere"],
      ]);
      assert.strictEqual((yield* folders.link(projects[0]!)).folder, path.join(root, "acme-soft"));
      assert.isFalse(yield* fileSystem.exists(path.join(root, "acme")));
    }).pipe(Effect.scoped),
  );

  it.effect("a repo folder goes to one project only; the other falls back to a new one", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      yield* fileSystem.makeDirectory(path.join(root, "abacus"), { recursive: true });
      const projects = [
        { id: 1, name: "Abacus" },
        { id: 2, name: "Abacus.lt" },
      ];
      const before = yield* folders.list(projects);
      assert.strictEqual(before.projects[1]!.choices[0]!.folder, path.join(root, "abacus"));
      assert.strictEqual((yield* folders.link(projects[0]!)).folder, path.join(root, "abacus"));
      const after = yield* folders.list(projects);
      assert.deepStrictEqual(after.projects[1]!.choices, [
        { folder: path.join(root, "abacus-lt"), existing: false },
      ]);
      const error = yield* Effect.flip(folders.link(projects[1]!, path.join(root, "abacus")));
      assert.strictEqual(error.reason, "invalid");
    }).pipe(Effect.scoped),
  );

  it.effect("puts a matching repo folder before the kept folder of an earlier link", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      const kept = yield* folders.link({ id: 1, name: "Abacus.lt" });
      assert.strictEqual(kept.folder, path.join(root, "abacus-lt"));
      yield* folders.unlink(1);
      yield* fileSystem.makeDirectory(path.join(root, "abacus"));
      const listed = yield* folders.list([{ id: 1, name: "Abacus.lt" }]);
      assert.deepStrictEqual(listed.projects[0]!.choices, [
        { folder: path.join(root, "abacus"), existing: true },
        { folder: kept.folder, existing: true },
      ]);
      const relinked = yield* folders.link({ id: 1, name: "Abacus.lt" }, kept.folder);
      assert.strictEqual(relinked.folder, kept.folder);
      assert.deepStrictEqual(relinked.choices, []);
    }).pipe(Effect.scoped),
  );

  it.effect("links a chosen second candidate; refuses a folder never offered", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders, workspaces } = yield* setup;
      const elsewhere = path.join(home, "elsewhere", "abacus");
      yield* fileSystem.makeDirectory(elsewhere, { recursive: true });
      yield* fileSystem.makeDirectory(path.join(root, "abacus"), { recursive: true });
      workspaces.t3.push({ folder: elsewhere, title: "Abacus" });
      const project = { id: 1, name: "Abacus" };
      const [row] = (yield* folders.list([project])).projects;
      assert.deepStrictEqual(
        row!.choices.map((choice) => choice.folder),
        [elsewhere, path.join(root, "abacus")],
      );

      for (const bad of [path.join(root, "evil"), path.join(root, "abacus", ".."), "/tmp"]) {
        assert.strictEqual((yield* Effect.flip(folders.link(project, bad))).reason, "invalid");
      }
      assert.isFalse(yield* fileSystem.exists(path.join(root, "evil")));
      assert.strictEqual(yield* folders.folderFor(1), null);
      assert.deepStrictEqual(workspaces.ensured, []);

      const linked = yield* folders.link(project, path.join(root, "abacus"));
      assert.strictEqual(linked.folder, path.join(root, "abacus"));
      assert.strictEqual(yield* folders.folderFor(1), path.join(root, "abacus"));
    }).pipe(Effect.scoped),
  );

  it.effect("never offers a T3 folder another link holds, nor a symlinked root entry", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders, workspaces } = yield* setup;
      const first = yield* folders.link({ id: 1, name: "DEF" });
      workspaces.t3.push({ folder: first.folder.toUpperCase(), title: "DEF" });
      const outside = path.join(home, "outside");
      yield* fileSystem.makeDirectory(outside);
      yield* fileSystem.symlink(outside, path.join(root, "abacus"));
      const listed = yield* folders.list([
        { id: 1, name: "DEF" },
        { id: 2, name: "def" },
        { id: 3, name: "Abacus" },
      ]);
      assert.deepStrictEqual(listed.projects[1]!.choices, [
        { folder: path.join(root, "def-2"), existing: false },
      ]);
      assert.deepStrictEqual(listed.projects[2]!.choices, [
        { folder: path.join(root, "abacus-2"), existing: false },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("never offers the root, an ancestor of it or home as a T3 folder", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders, workspaces } = yield* setup;
      yield* fileSystem.makeDirectory(root);
      for (const folder of [root, home, path.dirname(home)]) {
        workspaces.t3.push({ folder, title: "Code" });
      }
      const listed = yield* folders.list([{ id: 1, name: "Code" }]);
      assert.deepStrictEqual(listed.projects[0]!.choices, [
        { folder: path.join(root, "code"), existing: false },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("never offers a hidden folder", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      yield* fileSystem.makeDirectory(path.join(root, ".config"), { recursive: true });
      const listed = yield* folders.list([{ id: 1, name: ".config" }]);
      assert.deepStrictEqual(listed.projects[0]!.choices, [
        { folder: path.join(root, "config"), existing: false },
      ]);
    }).pipe(Effect.scoped),
  );
});
