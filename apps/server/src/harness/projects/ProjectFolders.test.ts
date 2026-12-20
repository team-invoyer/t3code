import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../../config.ts";
import { layer as foldersLayer, ProjectFolders } from "./ProjectFolders.ts";
import { ProjectWorkspaces } from "./ProjectWorkspaces.ts";
import { pickFolderName, projectSlug, slugVariants } from "./slug.ts";

describe("projectSlug", () => {
  it("makes lowercase kebab-case and folds Lithuanian letters", () => {
    assert.strictEqual(projectSlug("Kasdar"), "kasdar");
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
    assert.deepStrictEqual(slugVariants("Kasdar.lt"), ["kasdar-lt", "kasdar", "kasdar.lt"]);
    assert.deepStrictEqual(slugVariants("akountable.me"), [
      "akountable-me",
      "akountable",
      "akountable.me",
    ]);
    assert.deepStrictEqual(slugVariants("BRC API"), ["brc-api"]);
    assert.deepStrictEqual(slugVariants(".."), []);
    assert.deepStrictEqual(slugVariants("a/b"), ["a-b"]);
    assert.deepStrictEqual(slugVariants(".config"), ["config"]);
  });

  it("adds -2, -3 on a clash", () => {
    const taken = new Set(["kasdar", "kasdar-2"]);
    assert.strictEqual(
      pickFolderName("kasdar", (name) => taken.has(name)),
      "kasdar-3",
    );
    assert.strictEqual(
      pickFolderName("brc", (name) => taken.has(name)),
      "brc",
    );
  });
});

const fakeWorkspaces = () => {
  const running = new Map<string, number>();
  const ensured: Array<{ folder: string; title: string }> = [];
  const stopped: Array<string> = [];
  const t3: Array<{ folder: string; title: string }> = [];
  const service = ProjectWorkspaces.of({
    // Like the real service: a linked folder also becomes a T3 project.
    ensureProject: (input) =>
      Effect.sync(() => {
        ensured.push(input);
        if (!t3.some((entry) => entry.folder === input.folder)) t3.push(input);
      }),
    projectFolders: () => Effect.sync(() => [...t3]),
    runningSessions: (folder) => Effect.sync(() => running.get(folder) ?? 0),
    stopSessions: (folder) =>
      Effect.sync(() => {
        stopped.push(folder);
        const count = running.get(folder) ?? 0;
        running.delete(folder);
        return count;
      }),
  });
  return { running, ensured, stopped, t3, service };
};

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "harness-projects-home-" });
  const workspaces = fakeWorkspaces();
  const folders = yield* ProjectFolders.pipe(
    Effect.provide(
      foldersLayer.pipe(
        Layer.provide(Layer.succeed(ProjectWorkspaces, workspaces.service)),
        Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "harness-projects-" })),
      ),
    ),
  );
  return { fileSystem, path, home, root: path.join(home, "Code"), workspaces, folders };
});

const it_ = it.layer(NodeServices.layer);

it_("ProjectFolders", (it) => {
  it.effect("defaults the root to ~/Code and creates a missing folder on link", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders, workspaces } = yield* setup;
      assert.strictEqual(yield* folders.root(), root);
      const row = yield* folders.link({ id: 1, name: "Kasdar" });
      assert.strictEqual(row.folder, path.join(root, "kasdar"));
      assert.isTrue(yield* fileSystem.exists(row.folder));
      assert.strictEqual(yield* folders.folderFor(1), row.folder);
      assert.deepStrictEqual(workspaces.ensured, [{ folder: row.folder, title: "Kasdar" }]);
      assert.strictEqual(yield* folders.folderFor(2), null);
    }).pipe(Effect.scoped),
  );

  it.effect("gives a name another project holds -2, even after that project is unlinked", () =>
    Effect.gen(function* () {
      const { path, root, folders } = yield* setup;
      const first = yield* folders.link({ id: 1, name: "Kasdar" });
      const second = yield* folders.link({ id: 2, name: "kasdar" });
      yield* folders.unlink(1);
      const third = yield* folders.link({ id: 3, name: "KASDAR" });
      assert.strictEqual(first.folder, path.join(root, "kasdar"));
      assert.strictEqual(second.folder, path.join(root, "kasdar-2"));
      assert.strictEqual(third.folder, path.join(root, "kasdar-3"));
    }).pipe(Effect.scoped),
  );

  it.effect("adopts an existing folder of exactly that name no project holds", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      yield* fileSystem.makeDirectory(path.join(root, "brc"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(root, "brc", "keep.txt"), "work");
      yield* fileSystem.makeDirectory(path.join(root, "Webstrum-Site"));
      const brc = yield* folders.link({ id: 1, name: "BRC" });
      const site = yield* folders.link({ id: 2, name: "Webstrum site" });
      assert.strictEqual(brc.folder, path.join(root, "brc"));
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(brc.folder, "keep.txt")),
        "work",
      );
      assert.strictEqual(site.folder, path.join(root, "Webstrum-Site"));
      assert.strictEqual((yield* folders.link({ id: 3, name: "brc" })).folder, `${brc.folder}-2`);
    }).pipe(Effect.scoped),
  );

  it.effect("never adopts a file or a symlink leading out of the root", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders } = yield* setup;
      const outside = path.join(home, "elsewhere");
      yield* fileSystem.makeDirectory(outside);
      yield* fileSystem.makeDirectory(root);
      yield* fileSystem.writeFileString(path.join(root, "brc"), "a file");
      yield* fileSystem.symlink(outside, path.join(root, "kasdar"));
      assert.strictEqual(
        (yield* folders.link({ id: 1, name: "BRC" })).folder,
        path.join(root, "brc-2"),
      );
      assert.strictEqual(
        (yield* folders.link({ id: 2, name: "Kasdar" })).folder,
        path.join(root, "kasdar-2"),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reuses the project's own folder on a second link, recreating it if deleted", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      const first = yield* folders.link({ id: 1, name: "Kasdar" });
      yield* fileSystem.writeFileString(path.join(first.folder, "keep.txt"), "work");
      const again = yield* folders.link({ id: 1, name: "Kasdar" });
      assert.strictEqual(again.folder, first.folder);
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(first.folder, "keep.txt")),
        "work",
      );
      yield* fileSystem.remove(first.folder, { recursive: true });
      const recreated = yield* folders.link({ id: 1, name: "Kasdar" });
      assert.strictEqual(recreated.folder, path.join(root, "kasdar"));
      assert.isTrue(yield* fileSystem.exists(recreated.folder));
    }).pipe(Effect.scoped),
  );

  it.effect("unlink stops the folder's sessions and keeps the folder; relink reuses it", () =>
    Effect.gen(function* () {
      const { fileSystem, folders, workspaces } = yield* setup;
      const row = yield* folders.link({ id: 1, name: "BRC" });
      workspaces.running.set(row.folder, 2);
      const listed = yield* folders.list([{ id: 1, name: "BRC" }]);
      assert.strictEqual(listed.projects[0]!.runningSessions, 2);

      assert.deepStrictEqual(yield* folders.unlink(1), { stoppedSessions: 2 });
      assert.deepStrictEqual(workspaces.stopped, [row.folder]);
      assert.isTrue(yield* fileSystem.exists(row.folder));
      assert.strictEqual(yield* folders.folderFor(1), null);
      const error = yield* Effect.flip(folders.unlink(1));
      assert.strictEqual(error.reason, "not-linked");

      assert.strictEqual((yield* folders.link({ id: 1, name: "BRC" })).folder, row.folder);
    }).pipe(Effect.scoped),
  );

  it.effect("changing the root moves no folder; new links go under the new root", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, folders } = yield* setup;
      const old = yield* folders.link({ id: 1, name: "Kasdar" });
      const newRoot = yield* folders.setRoot("~/Projects");
      assert.strictEqual(newRoot, path.join(home, "Projects"));
      assert.strictEqual(yield* folders.folderFor(1), old.folder);
      assert.isTrue(yield* fileSystem.exists(old.folder));
      const next = yield* folders.link({ id: 2, name: "Invoyer" });
      assert.strictEqual(next.folder, path.join(newRoot, "invoyer"));
      const listed = yield* folders.list([
        { id: 1, name: "Kasdar" },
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
      yield* fileSystem.makeDirectory(path.join(root, "kasdar"), { recursive: true });
      yield* fileSystem.makeDirectory(path.join(root, "akountable.me"));
      const brc = path.join(home, "elsewhere", "brc");
      yield* fileSystem.makeDirectory(brc, { recursive: true });
      workspaces.t3.push({ folder: brc, title: "BRC" });
      const listed = yield* folders.list([
        { id: 1, name: "Kasdar.lt" },
        { id: 2, name: "akountable.me" },
        { id: 3, name: "BRC" },
        { id: 4, name: "Garden Booking" },
        { id: 5, name: "BRC API" },
      ]);
      assert.deepStrictEqual(
        listed.projects.map((row) => [row.folder, row.choices]),
        [
          [path.join(root, "kasdar"), [{ folder: path.join(root, "kasdar"), existing: true }]],
          [
            path.join(root, "akountable.me"),
            [{ folder: path.join(root, "akountable.me"), existing: true }],
          ],
          [brc, [{ folder: brc, existing: true }]],
          [
            path.join(root, "garden-booking"),
            [{ folder: path.join(root, "garden-booking"), existing: false }],
          ],
          [path.join(root, "brc-api"), [{ folder: path.join(root, "brc-api"), existing: false }]],
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("a repo folder goes to one project only; the other falls back to a new one", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      yield* fileSystem.makeDirectory(path.join(root, "kasdar"), { recursive: true });
      const projects = [
        { id: 1, name: "Kasdar" },
        { id: 2, name: "Kasdar.lt" },
      ];
      const before = yield* folders.list(projects);
      assert.strictEqual(before.projects[1]!.choices[0]!.folder, path.join(root, "kasdar"));
      assert.strictEqual((yield* folders.link(projects[0]!)).folder, path.join(root, "kasdar"));
      const after = yield* folders.list(projects);
      assert.deepStrictEqual(after.projects[1]!.choices, [
        { folder: path.join(root, "kasdar-lt"), existing: false },
      ]);
      const error = yield* Effect.flip(folders.link(projects[1]!, path.join(root, "kasdar")));
      assert.strictEqual(error.reason, "invalid");
    }).pipe(Effect.scoped),
  );

  it.effect("puts a matching repo folder before the kept folder of an earlier link", () =>
    Effect.gen(function* () {
      const { fileSystem, path, root, folders } = yield* setup;
      const kept = yield* folders.link({ id: 1, name: "Kasdar.lt" });
      assert.strictEqual(kept.folder, path.join(root, "kasdar-lt"));
      yield* folders.unlink(1);
      yield* fileSystem.makeDirectory(path.join(root, "kasdar"));
      const listed = yield* folders.list([{ id: 1, name: "Kasdar.lt" }]);
      assert.deepStrictEqual(listed.projects[0]!.choices, [
        { folder: path.join(root, "kasdar"), existing: true },
        { folder: kept.folder, existing: true },
      ]);
      const relinked = yield* folders.link({ id: 1, name: "Kasdar.lt" }, kept.folder);
      assert.strictEqual(relinked.folder, kept.folder);
      assert.deepStrictEqual(relinked.choices, []);
    }).pipe(Effect.scoped),
  );

  it.effect("links a chosen second candidate; refuses a folder never offered", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders, workspaces } = yield* setup;
      const elsewhere = path.join(home, "elsewhere", "kasdar");
      yield* fileSystem.makeDirectory(elsewhere, { recursive: true });
      yield* fileSystem.makeDirectory(path.join(root, "kasdar"), { recursive: true });
      workspaces.t3.push({ folder: elsewhere, title: "Kasdar" });
      const project = { id: 1, name: "Kasdar" };
      const [row] = (yield* folders.list([project])).projects;
      assert.deepStrictEqual(
        row!.choices.map((choice) => choice.folder),
        [elsewhere, path.join(root, "kasdar")],
      );

      for (const bad of [path.join(root, "evil"), path.join(root, "kasdar", ".."), "/tmp"]) {
        assert.strictEqual((yield* Effect.flip(folders.link(project, bad))).reason, "invalid");
      }
      assert.isFalse(yield* fileSystem.exists(path.join(root, "evil")));
      assert.strictEqual(yield* folders.folderFor(1), null);
      assert.deepStrictEqual(workspaces.ensured, []);

      const linked = yield* folders.link(project, path.join(root, "kasdar"));
      assert.strictEqual(linked.folder, path.join(root, "kasdar"));
      assert.strictEqual(yield* folders.folderFor(1), path.join(root, "kasdar"));
    }).pipe(Effect.scoped),
  );

  it.effect("never offers a T3 folder another link holds, nor a symlinked root entry", () =>
    Effect.gen(function* () {
      const { fileSystem, path, home, root, folders, workspaces } = yield* setup;
      const first = yield* folders.link({ id: 1, name: "BRC" });
      workspaces.t3.push({ folder: first.folder.toUpperCase(), title: "BRC" });
      const outside = path.join(home, "outside");
      yield* fileSystem.makeDirectory(outside);
      yield* fileSystem.symlink(outside, path.join(root, "kasdar"));
      const listed = yield* folders.list([
        { id: 1, name: "BRC" },
        { id: 2, name: "brc" },
        { id: 3, name: "Kasdar" },
      ]);
      assert.deepStrictEqual(listed.projects[1]!.choices, [
        { folder: path.join(root, "brc-2"), existing: false },
      ]);
      assert.deepStrictEqual(listed.projects[2]!.choices, [
        { folder: path.join(root, "kasdar-2"), existing: false },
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
