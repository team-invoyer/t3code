import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { TaskFolder } from "@t3tools/contracts/workspaceFolders";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ServerConfig } from "../../config.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import { projectFolders } from "../../workspace/WorkspaceFolders.ts";
import * as KnownRepositories from "./KnownRepositories.ts";
import * as ProjectRepositories from "./ProjectRepositories.ts";
import { ProjectWorkspacesError } from "./ProjectWorkspaces.ts";
import { layerTestGit, makeRepositories } from "./repositories.testkit.ts";

const projectId = ProjectId.make("project-1");

const withShop = <A, E>(
  test: (
    context: Effect.Success<typeof makeRepositories> & {
      readonly shop: string;
      readonly repositories: ProjectRepositories.ProjectRepositories["Service"];
      readonly store: TaskFolderStore.TaskFolderStore["Service"];
    },
  ) => Effect.Effect<A, E, Layer.Success<typeof layerTestGit>>,
) =>
  Effect.gen(function* () {
    const made = yield* makeRepositories;
    const shop = made.path.join(made.tmp, "shop");
    yield* made.fileSystem.makeDirectory(shop);
    const layer = ProjectRepositories.layer.pipe(
      Layer.provideMerge(TaskFolderStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
      Layer.provide(
        Layer.succeed(ProjectStore.ProjectStoreV2, {
          get: (id: ProjectId) =>
            Effect.succeed(
              id === projectId
                ? Option.some({ projectId, workspaceRoot: shop, trackedFolders: [] })
                : Option.none(),
            ),
        } as never),
      ),
    );
    return yield* Effect.gen(function* () {
      return yield* test({
        ...made,
        shop,
        repositories: yield* ProjectRepositories.ProjectRepositories,
        store: yield* TaskFolderStore.TaskFolderStore,
      });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(layerTestGit), Effect.scoped);

const refusal = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("the repositories that count in a project", () => {
  const ADDRESS = "https://github.com/team/api.git";
  /** No chat of the project is at work, and no process of one is left. */
  const free = Effect.succeed(true);
  /** As Resolver's server runs: a list that outlives it. */
  const server = <A, E, R>(
    /** The folders of the projects there are when it starts; null when they can't be read. */
    roots: ReadonlyArray<string> | null,
    test: (known: KnownRepositories.KnownRepositories["Service"]) => Effect.Effect<A, E, R>,
  ) =>
    Effect.service(KnownRepositories.KnownRepositories).pipe(
      Effect.flatMap(test),
      Effect.provide(
        KnownRepositories.layer.pipe(
          Layer.provide(
            Layer.succeed(ProjectStore.ProjectStoreV2, {
              list: () =>
                roots === null
                  ? Effect.fail(
                      new ProjectStore.ProjectStoreV2Error({ operation: "list", cause: "gone" }),
                    )
                  : Effect.succeed(roots.map((workspaceRoot) => ({ workspaceRoot }))),
            } as never),
          ),
        ),
        { local: true },
      ),
    );

  it.live("one that appears later counts nowhere until the owner adds it", () =>
    withShop(({ path, shop, local, run, repositories }) =>
      Effect.gen(function* () {
        const web = yield* local("shop/web");
        const names = repositories
          .list(projectId)
          .pipe(Effect.map((found) => found.map(({ name }) => name)));
        const inT3 = projectFolders({ workspaceRoot: shop, trackedFolders: [] }).pipe(
          Effect.map((found) => found.map((folder) => path.relative(shop, folder.path))),
        );
        yield* server([shop], () =>
          Effect.map(names, (found) => assert.deepStrictEqual(found, ["web"])),
        );
        const made = yield* local("shop/made");
        yield* run(made, "remote", "add", "origin", ADDRESS.replace("//", "//someone:word@"));
        const shown = { name: "made", folder: made, remote: ADDRESS };
        yield* server([shop], (known) =>
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* names, ["web"]);
            assert.deepStrictEqual(yield* inT3, ["web"]);
            for (const named of ["made", made, path.join(made, "src")])
              assert.strictEqual(
                yield* refusal(repositories.resolve(projectId, named)),
                "made is new in this project. The owner adds it under Projects first.",
              );
            assert.deepStrictEqual(yield* known.list(shop), [
              { ...shown, known: false },
              { name: "web", folder: web, remote: null, known: true },
            ]);
            const CHANGED = "made changed since it was shown to you. Look again.";
            for (const other of [{ remote: null }, { folder: web }])
              assert.strictEqual(
                yield* refusal(known.add(shop, { ...shown, ...other }, free)),
                CHANGED,
              );
            assert.deepStrictEqual(yield* names, ["web"]);
            yield* known.add(shop, shown, free);
            assert.deepStrictEqual(yield* names, ["made", "web"]);
            assert.deepStrictEqual(yield* inT3, ["made", "web"]);
          }),
        );
        yield* server([shop], () =>
          Effect.map(names, (found) => assert.deepStrictEqual(found, ["made", "web"])),
        );
      }),
    ),
  );

  it.live("is not added while a chat of the project is at work", () =>
    withShop(({ shop, local, repositories }) =>
      server([shop], (known) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* repositories.list(projectId), []);
          const folder = yield* local("shop/made");
          const shown = { name: "made", folder, remote: null };
          const names = repositories.list(projectId).pipe(Effect.orDie);
          let seen = 0;
          // A chat that starts while the others end has to start with it on the list.
          const chats = <E>(areIdle: Effect.Effect<boolean, E>) =>
            names.pipe(
              Effect.tap((found) => Effect.sync(() => void (seen = found.length))),
              Effect.andThen(areIdle),
            );
          assert.strictEqual(
            yield* refusal(known.add(shop, shown, chats(Effect.succeed(false)))),
            "A chat of this project is at work. Add it when it is done.",
          );
          assert.deepStrictEqual([seen, yield* names], [1, []]);
          const lost = new ProjectWorkspacesError({ operation: "endIdleChats", detail: "lost" });
          assert.include(yield* refusal(known.add(shop, shown, chats(Effect.fail(lost)))), "lost");
          assert.deepStrictEqual(yield* names, []);
          yield* known.add(shop, shown, chats(free));
          assert.lengthOf(yield* names, 1);
        }),
      ),
    ),
  );

  it.live("two that are added at once and refused are both unknown after it", () =>
    withShop(({ fileSystem, shop, local, repositories }) =>
      Effect.gen(function* () {
        const gone = yield* local("shop/gone");
        const names = repositories.list(projectId).pipe(Effect.orDie);
        yield* server([shop], (known) =>
          Effect.gen(function* () {
            const first = { name: "first", folder: yield* local("shop/first"), remote: null };
            const second = { name: "second", folder: yield* local("shop/second"), remote: null };
            const firstEnds = yield* Deferred.make<void>();
            const firstAnswers = yield* Deferred.make<boolean>();
            const secondAnswers = yield* Deferred.make<boolean>();
            const one = yield* known
              .add(
                shop,
                first,
                Deferred.succeed(firstEnds, undefined).pipe(
                  Effect.andThen(Deferred.await(firstAnswers)),
                ),
              )
              .pipe(refusal, Effect.forkChild({ startImmediately: true }));
            yield* Deferred.await(firstEnds);
            const other = yield* known
              .add(shop, second, Deferred.await(secondAnswers))
              .pipe(refusal, Effect.forkChild({ startImmediately: true }));
            // The owner looks meanwhile, and something else is gone by then.
            yield* fileSystem.remove(gone, { recursive: true });
            yield* known.list(shop);
            yield* Deferred.succeed(firstAnswers, false);
            const AT_WORK = "A chat of this project is at work. Add it when it is done.";
            assert.strictEqual(yield* Fiber.join(one), AT_WORK);
            yield* Deferred.succeed(secondAnswers, false);
            assert.strictEqual(yield* Fiber.join(other), AT_WORK);
            assert.deepStrictEqual(yield* names, []);
          }),
        );
        yield* server([shop], () =>
          Effect.map(names, (found) => assert.deepStrictEqual(found, [])),
        );
      }),
    ),
  );

  it.live("is not added while its git would run programs of its own", () =>
    withShop(({ fileSystem, path, shop, local, run, repositories }) =>
      server([shop], (known) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* repositories.list(projectId), []);
          const folder = yield* local("shop/made");
          const shown = { name: "made", folder, remote: null };
          const refused = (what: string) =>
            Effect.map(refusal(known.add(shop, shown, free)), (detail) =>
              assert.strictEqual(
                detail,
                `made has something of its own in its .git folder that could run programs: ${what}. Remove it first.`,
              ),
            );
          for (const [name, value] of [
            ["core.fsmonitor", "./watch"],
            ["core.sshCommand", "./dial"],
            ["filter.x.clean", "./clean"],
            ["remote.origin.url", "ext::./dial"],
            ["remote.origin.uploadpack", "./dial"],
          ] as const) {
            yield* run(folder, "config", name, value);
            yield* refused(name.toLowerCase());
            yield* run(folder, "config", "--unset", name);
          }
          const hook = path.join(folder, ".git/hooks/post-checkout");
          yield* fileSystem.makeDirectory(path.dirname(hook), { recursive: true });
          yield* fileSystem.writeFileString(hook, "#!/bin/sh\n");
          yield* refused("hooks/post-checkout");
          yield* fileSystem.remove(hook);
          // A program of a chat can write there until the chats have ended.
          const ending = <A, E, R>(change: Effect.Effect<A, E, R>) =>
            Effect.as(Effect.orDie(change), true);
          const CHANGED = "made changed since it was shown to you. Look again.";
          const late = run(folder, "config", "core.fsmonitor", "./watch");
          assert.include(
            yield* refusal(known.add(shop, shown, ending(late))),
            "could run programs: core.fsmonitor.",
          );
          assert.lengthOf(yield* repositories.list(projectId), 0);
          yield* run(folder, "config", "--unset", "core.fsmonitor");
          const moved = run(folder, "remote", "add", "origin", ADDRESS);
          assert.strictEqual(yield* refusal(known.add(shop, shown, ending(moved))), CHANGED);
          yield* run(folder, "remote", "remove", "origin");
          const swapped = fileSystem
            .rename(folder, `${folder}-before`)
            .pipe(Effect.andThen(local("shop/made")));
          assert.strictEqual(yield* refusal(known.add(shop, shown, ending(swapped))), CHANGED);
          assert.lengthOf(yield* repositories.list(projectId), 0);
          yield* fileSystem.remove(`${folder}-before`, { recursive: true });
          yield* run(folder, "config", "submodule.lib.url", "https://github.com/team/lib.git");
          yield* known.add(shop, shown, free);
          assert.lengthOf(yield* repositories.list(projectId), 1);
        }),
      ),
    ),
  );

  it.live("the project's own folder is one of them", () =>
    withShop(({ shop, local, repositories }) =>
      server([shop], (known) =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* known.list(shop), []);
          yield* local("shop");
          assert.isNull(yield* repositories.mainFolder(projectId));
          const shown = { name: ".", folder: shop, remote: null };
          assert.deepStrictEqual(yield* known.list(shop), [{ ...shown, known: false }]);
          yield* known.add(shop, shown, free);
          assert.strictEqual(yield* repositories.mainFolder(projectId), shop);
        }),
      ),
    ),
  );

  it.live("one that is a repository when it is first seen counts", () =>
    withShop(({ shop, local, repositories }) =>
      Effect.gen(function* () {
        yield* local("shop");
        yield* server([shop], () =>
          Effect.map(repositories.mainFolder(projectId), (folder) =>
            assert.strictEqual(folder, shop),
          ),
        );
      }),
    ),
  );

  it.live("a list is made at the server's start and by the owner, and by no look", () =>
    withShop(({ path, shop, local, repositories }) =>
      Effect.gen(function* () {
        yield* local("shop/web");
        const names = Effect.map(repositories.list(projectId), (found) =>
          found.map(({ name }) => name),
        );
        yield* server([], (known) =>
          Effect.gen(function* () {
            for (const look of [names, names]) assert.deepStrictEqual(yield* look, []);
            assert.isFalse(yield* repositories.several(projectId));
            assert.deepStrictEqual(
              (yield* known.list(shop)).map(({ known: isKnown }) => isKnown),
              [false],
            );
            assert.include(yield* refusal(repositories.resolve(projectId, "web")), "web is new");
            yield* known.begin(shop);
            assert.deepStrictEqual(yield* names, ["web"]);
            yield* local("shop/later");
            yield* known.begin(shop);
            assert.deepStrictEqual(yield* names, ["web"]);
          }),
        );
        yield* server([shop], () =>
          Effect.map(names, (now) => assert.deepStrictEqual(now, ["web"])),
        );
        // The owner can add one by one, too, in a project that has no list yet.
        const other = yield* local("other/api");
        yield* server([], (known) =>
          Effect.gen(function* () {
            const folder = path.dirname(other);
            yield* known.add(folder, { name: "api", folder: other, remote: null }, free);
            assert.isTrue((yield* known.list(folder))[0]!.known);
          }),
        );
      }),
    ),
  );

  it.live("only the first start with lists makes them, and only for the projects there are", () =>
    withShop(({ fileSystem, path, shop, local, run, repositories }) =>
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig;
        const file = path.join(stateDir, "harness-known-repositories.json");
        const names = Effect.map(repositories.list(projectId), (found) =>
          found.map(({ name }) => name),
        );
        for (const name of ["api", "web"]) yield* local(`shop/${name}`);
        // What the owner worked in before stays, whatever its git settings.
        yield* run(path.join(shop, "web"), "config", "core.hooksPath", ".hooks/_");
        // Projects that can't be read are no reason to do without their lists for good.
        yield* server(null, () => Effect.map(names, (now) => assert.deepStrictEqual(now, [])));
        assert.isFalse(yield* fileSystem.exists(file));
        const later = path.join(path.dirname(shop), "later");
        yield* server([shop, later], () =>
          Effect.map(names, (now) => assert.deepStrictEqual(now, ["api", "web"])),
        );
        yield* local("later/made");
        yield* server([shop, later], (known) =>
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* names, ["api", "web"]);
            assert.deepStrictEqual(
              (yield* known.list(later)).map(({ known: isKnown }) => isKnown),
              [false],
            );
          }),
        );
        // A first start without any project was one, too.
        yield* fileSystem.remove(file);
        yield* server([], () => Effect.void);
        yield* server([shop], () => Effect.map(names, (now) => assert.deepStrictEqual(now, [])));
      }),
    ),
  );

  it.live("one that is gone leaves the list at the start and at the owner's look", () =>
    withShop(({ fileSystem, path, shop, local, repositories }) =>
      Effect.gen(function* () {
        const names = Effect.map(repositories.list(projectId), (found) =>
          found.map(({ name }) => name),
        );
        const removed = (folder: string) => fileSystem.remove(folder, { recursive: true });
        for (const name of ["api", "app", "web"]) yield* local(`shop/${name}`);
        yield* server([shop], () => names);
        yield* removed(path.join(shop, "api"));
        yield* server([shop], (known) =>
          Effect.gen(function* () {
            yield* local("shop/api");
            assert.deepStrictEqual(yield* names, ["app", "web"]);
            // Another one under its name is new at once, whoever looked in between.
            yield* fileSystem.rename(path.join(shop, "web"), `${shop}-web`);
            yield* local("shop/web");
            assert.deepStrictEqual(yield* names, ["app"]);
            assert.include(yield* refusal(repositories.resolve(projectId, "web")), "web is new");
            // The very same one is still the owner's.
            yield* removed(path.join(shop, "web"));
            yield* fileSystem.rename(`${shop}-web`, path.join(shop, "web"));
            assert.deepStrictEqual(yield* names, ["app", "web"]);
            yield* removed(path.join(shop, "web"));
            yield* local("shop/web");
            const listed = yield* known.list(shop);
            assert.isFalse(listed.find(({ name }) => name === "web")!.known);
            assert.deepStrictEqual(yield* names, ["app"]);
          }),
        );
        // A disk that is not there says nothing of what is gone.
        const away = `${shop}-away`;
        yield* fileSystem.rename(shop, away);
        yield* server([shop], (known) => known.list(shop));
        yield* fileSystem.rename(away, shop);
        yield* server([shop], () =>
          Effect.map(names, (now) => assert.deepStrictEqual(now, ["app"])),
        );
      }),
    ),
  );

  it.live("a list from before says which ones it means from the next start on", () =>
    withShop(({ fileSystem, path, shop, local, repositories }) =>
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig;
        const names = Effect.map(repositories.list(projectId), (found) =>
          found.map(({ name }) => name),
        );
        yield* local("shop/web");
        const root = yield* fileSystem.realPath(shop);
        yield* fileSystem.makeDirectory(stateDir, { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(stateDir, "harness-known-repositories.json"),
          `[{"root":${JSON.stringify(root)},"names":["web"]}]`,
        );
        yield* server([shop], () =>
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* names, ["web"]);
            yield* fileSystem.remove(path.join(shop, "web"), { recursive: true });
            yield* local("shop/web");
            assert.deepStrictEqual(yield* names, []);
          }),
        );
        yield* server([shop], () =>
          Effect.map(names, (found) => assert.deepStrictEqual(found, [])),
        );
      }),
    ),
  );

  it.live("a list that can't be read lets none count, and stays as it is", () =>
    withShop(({ fileSystem, path, shop, local, repositories }) =>
      Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig;
        const web = yield* local("shop/web");
        const file = path.join(stateDir, "harness-known-repositories.json");
        yield* fileSystem.makeDirectory(stateDir, { recursive: true });
        yield* fileSystem.writeFileString(file, "[{");
        yield* server([shop], (known) =>
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* repositories.list(projectId), []);
            const shown = { name: "web", folder: web, remote: null };
            assert.include(yield* refusal(known.add(shop, shown, free)), "Nothing was added.");
          }),
        );
        assert.strictEqual(yield* fileSystem.readFileString(file), "[{");
        yield* fileSystem.remove(file);
        // Not even whether there is a list can be seen: that is no first start.
        yield* server([shop], () =>
          Effect.map(repositories.list(projectId), (found) => assert.lengthOf(found, 1)),
        );
        yield* fileSystem.chmod(stateDir, 0);
        yield* server([shop], () =>
          Effect.map(repositories.list(projectId), (found) => assert.deepStrictEqual(found, [])),
        ).pipe(Effect.ensuring(Effect.ignore(fileSystem.chmod(stateDir, 0o700))));
        yield* fileSystem.remove(file);
      }),
    ),
  );
});

describe("ProjectRepositories", () => {
  it.live("a plain folder with two repositories has several", () =>
    withShop(({ path, shop, local, repositories }) =>
      Effect.gen(function* () {
        assert.isFalse(yield* repositories.several(projectId));
        const web = yield* local("shop/web");
        const api = yield* local("shop/packages/api");
        assert.isTrue(yield* repositories.several(projectId));
        // Named by where they are, so `<project>/<name>` is always the main folder.
        assert.deepStrictEqual(yield* repositories.list(projectId), [
          { name: path.join("packages", "api"), folder: api },
          { name: "web", folder: web },
        ]);
        assert.strictEqual(path.join(shop, "web"), web);
      }),
    ),
  );

  it.live("a repository that contains another has one", () =>
    withShop(({ local, repositories }) =>
      Effect.gen(function* () {
        yield* local("shop");
        yield* local("shop/plugin");
        assert.isFalse(yield* repositories.several(projectId));
      }),
    ),
  );

  it.live("git worktrees beside the repositories are not listed", () =>
    withShop(({ path, shop, local, run, repositories }) =>
      Effect.gen(function* () {
        const api = yield* local("shop/api");
        yield* run(api, "worktree", "add", "-b", "T-1", path.join(shop, "api-1"));
        assert.deepStrictEqual(
          (yield* repositories.list(projectId)).map(({ name }) => name),
          ["api"],
        );
      }),
    ),
  );

  it.live("a path in a ticket folder resolves to its repository", () =>
    withShop(({ path, tmp, shop, local, repositories, store }) =>
      Effect.gen(function* () {
        const api = yield* local("shop/api");
        const found = { name: "api", folder: api };
        const root = path.join(tmp, "worktrees", "shop", "T-1");
        const ticketFolder: TaskFolder = {
          root,
          projectId,
          projectRoot: shop,
          anchor: shop,
          projectPath: root,
          projectIsWorktree: false,
          repositories: [],
        };
        yield* store.put(ticketFolder);
        for (const named of [
          "api",
          "./api/",
          api,
          path.join(root, "api"),
          path.join(root, "api", "src"),
        ]) {
          assert.deepStrictEqual(yield* repositories.resolve(projectId, named), found);
        }
        // Another project's ticket folder is no way into this one's repositories.
        const foreign = path.join(tmp, "worktrees", "other", "T-2");
        yield* store.put({
          ...ticketFolder,
          projectId: ProjectId.make("project-2"),
          root: foreign,
          projectPath: foreign,
        });
        assert.include(
          yield* refusal(repositories.resolve(projectId, path.join(foreign, "api"))),
          "is not a repository of this project.",
        );
      }),
    ),
  );

  it.live("an unknown name lists what there is", () =>
    withShop(({ shop, local, repositories }) =>
      Effect.gen(function* () {
        yield* local("shop/api");
        yield* local("shop/web");
        const elsewhere = yield* local("other/api");
        for (const named of ["wbe", shop, elsewhere, "../other/api", "api/../../other/api"]) {
          assert.strictEqual(
            yield* refusal(repositories.resolve(projectId, named)),
            `"${named}" is not a repository of this project. It has: api, web.`,
          );
        }
      }),
    ),
  );

  it.live(
    "the start is the remote's newest main commit while the main folder stands on a ticket branch",
    () =>
      withShop(({ cloned, publish, run, commit, repositories }) =>
        Effect.gen(function* () {
          const folder = yield* cloned("shop/api");
          yield* run(folder, "switch", "-c", "feature/T-9");
          yield* commit(folder, "other-ticket.txt");
          const newest = yield* publish("shop/api", "newer.txt");
          const before = yield* run(folder, "status", "--porcelain", "--branch");
          assert.deepStrictEqual(yield* repositories.start({ name: "api", folder }), {
            commit: newest,
            base: "origin/main",
          });
          assert.strictEqual(yield* run(folder, "status", "--porcelain", "--branch"), before);
        }),
      ),
  );

  it.live("a local main branch with unpushed commits is not the start", () =>
    withShop(({ cloned, run, commit, repositories }) =>
      Effect.gen(function* () {
        const folder = yield* cloned("shop/api", "master");
        const pushed = yield* run(folder, "rev-parse", "origin/master");
        yield* commit(folder, "unpushed.txt");
        assert.deepStrictEqual(yield* repositories.start({ name: "api", folder }), {
          commit: pushed,
          base: "origin/master",
        });
      }),
    ),
  );

  it.live("the main branch is asked once when it is unknown", () =>
    withShop(({ cloned, tmp, run, repositories, originOf }) =>
      Effect.gen(function* () {
        const folder = yield* cloned("shop/api", "trunk");
        yield* run(folder, "remote", "set-head", "origin", "--delete");
        assert.strictEqual(
          (yield* repositories.start({ name: "api", folder })).base,
          "origin/trunk",
        );
        assert.strictEqual(
          yield* run(folder, "symbolic-ref", "refs/remotes/origin/HEAD"),
          "refs/remotes/origin/trunk",
        );

        // A remote whose HEAD names no branch does not say it, and nothing is guessed.
        yield* run(folder, "remote", "set-head", "origin", "--delete");
        const origin = `--git-dir=${originOf("shop/api")}`;
        yield* run(tmp, origin, "symbolic-ref", "HEAD", "refs/heads/nowhere");
        assert.strictEqual(
          yield* refusal(repositories.start({ name: "api", folder })),
          "GitHub does not say which branch of api is the main one, so no copy was made.",
        );
      }),
    ),
  );

  it.live("without a remote local main or master is the start", () =>
    withShop(({ local, run, commit, repositories }) =>
      Effect.gen(function* () {
        const master = yield* local("shop/old", "master");
        const oldest = yield* run(master, "rev-parse", "HEAD");
        yield* run(master, "switch", "-c", "T-9");
        yield* commit(master, "other-ticket.txt");
        assert.deepStrictEqual(yield* repositories.start({ name: "old", folder: master }), {
          commit: oldest,
          base: "master",
        });
        yield* run(master, "branch", "main", "T-9");
        assert.strictEqual(
          (yield* repositories.start({ name: "old", folder: master })).base,
          "main",
        );

        const neither = yield* local("shop/odd", "develop");
        assert.strictEqual(
          yield* refusal(repositories.start({ name: "odd", folder: neither })),
          "GitHub does not say which branch of odd is the main one, so no copy was made.",
        );
      }),
    ),
  );

  it.live("a branch is looked for on the remote as it is now", () =>
    withShop(({ tmp, cloned, local, publish, run, repositories, originOf }) =>
      Effect.gen(function* () {
        const api = { name: "api", folder: yield* cloned("shop/api") };
        const branch = "feature/T-1";
        assert.isNull(yield* repositories.remoteBranch(api, branch));
        const pushed = yield* publish("shop/api", "from-elsewhere.txt", branch);
        assert.strictEqual(yield* repositories.remoteBranch(api, branch), pushed);
        // One the remote has no more leaves its old mark in the clone, which does not count.
        yield* run(
          tmp,
          `--git-dir=${originOf("shop/api")}`,
          "update-ref",
          "-d",
          `refs/heads/${branch}`,
        );
        assert.isNull(yield* repositories.remoteBranch(api, branch));
        const tool = { name: "tool", folder: yield* local("shop/tool") };
        assert.isNull(yield* repositories.remoteBranch(tool, branch));
      }),
    ),
  );

  it.live("an unreachable remote is refused", () =>
    withShop(({ cloned, fileSystem, repositories, originOf }) =>
      Effect.gen(function* () {
        const folder = yield* cloned("shop/api");
        yield* fileSystem.remove(originOf("shop/api"), { recursive: true });
        for (const asked of [
          repositories.start({ name: "api", folder }).pipe(Effect.asVoid),
          repositories.remoteBranch({ name: "api", folder }, "feature/T-1").pipe(Effect.asVoid),
        ]) {
          assert.strictEqual(
            yield* refusal(asked),
            "api could not be fetched from GitHub, so no copy was made. Try again when it can be reached.",
          );
        }
      }),
    ),
  );
});
