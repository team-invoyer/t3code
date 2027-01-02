import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_IOS_TEAM_ID: process.env.T3CODE_IOS_TEAM_ID,
    T3CODE_IOS_PERSONAL_TEAM: process.env.T3CODE_IOS_PERSONAL_TEAM,
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: process.env.T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined, signing: Record<string, string> = {}) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  for (const name of [
    "T3CODE_IOS_TEAM_ID",
    "T3CODE_IOS_PERSONAL_TEAM",
    "T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID",
  ]) {
    vi.stubEnv(name, signing[name]);
  }
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.invoyer.harness"],
  ["production", "com.invoyer.harness"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // No hosted web origin claims Harness links.
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.android?.intentFilters).toBeUndefined();
  expect(config.scheme).toBe("harness");
});

const freeAppleId = {
  T3CODE_IOS_PERSONAL_TEAM: "1",
  T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: "com.invoyer.harness.free",
};

// With a team in the project Expo stops making signing profiles, so none may slip in.
it.each([
  ["no team", {}, "com.invoyer.harness"],
  ["an empty team", { T3CODE_IOS_TEAM_ID: " " }, "com.invoyer.harness"],
  ["a free Apple ID", freeAppleId, "com.invoyer.harness.free"],
  [
    "a free Apple ID beside a team",
    { ...freeAppleId, T3CODE_IOS_TEAM_ID: "ABCDE12345" },
    "com.invoyer.harness.free",
  ],
])("signs for no Apple team with %s", async (_, signing, identifier) => {
  const config = await loadConfig("production", signing);
  expect(config.ios).not.toHaveProperty("appleTeamId");
  expect(config.ios?.bundleIdentifier).toBe(identifier);
});

it("signs for the Apple team from the environment", async () => {
  const config = await loadConfig("production", { T3CODE_IOS_TEAM_ID: "ABCDE12345" });
  expect(config.ios?.appleTeamId).toBe("ABCDE12345");
  expect(config.ios?.bundleIdentifier).toBe("com.invoyer.harness");
});

it("rejects a team id that Apple could not have given", async () => {
  await expect(loadConfig("production", { T3CODE_IOS_TEAM_ID: "My Team" })).rejects.toThrow(
    "T3CODE_IOS_TEAM_ID must be the 10-character Apple Team ID.",
  );
});

// Each of these needs an identifier or a capability at Apple that Resolver's team does not have.
it.each([
  ["alerts with a team", { T3CODE_IOS_TEAM_ID: "ABCDE12345" }, true],
  // Apple refuses to sign alerts for a free Apple ID.
  ["no alerts with a free Apple ID", freeAppleId, false],
])("asks Apple for %s", async (_, signing, alerts) => {
  const { plugins = [] } = await loadConfig("production", signing);
  const names = plugins.map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin));
  const options = (name: string) =>
    plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === name)?.[1];
  // Their group with the app is signed for a free Apple ID too.
  expect(names).toContain("expo-widgets");
  expect(options("expo-sharing")).toMatchObject({ ios: { enabled: false } });
  expect(options("@clerk/expo")).toMatchObject({ appleSignIn: false });
  expect(options("expo-notifications")).toMatchObject({ enableRemoteNotifications: alerts });
  // Without `mode` the build gets Apple's Sandbox, which an app installed from this Mac needs.
  expect(options("expo-notifications")).not.toHaveProperty("mode");
});

it("gives the widgets our own identifiers, and only iOS has them", async () => {
  const widgetsOf = async (variant: string, signing?: Record<string, string>) => {
    const { plugins = [] } = await loadConfig(variant, signing);
    return plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === "expo-widgets")?.[1] as {
      readonly enableAndroid?: boolean;
      readonly widgets: ReadonlyArray<{
        readonly name: string;
        readonly android: null;
        readonly ios: { readonly supportedFamilies: ReadonlyArray<string> };
      }>;
    };
  };
  const production = await widgetsOf("production");
  expect(production).toMatchObject({
    bundleIdentifier: "com.invoyer.harness.widgets",
    groupIdentifier: "group.com.invoyer.harness",
  });
  expect(await widgetsOf("development")).toMatchObject({
    bundleIdentifier: "com.invoyer.harness.dev.widgets",
    groupIdentifier: "group.com.invoyer.harness.dev",
  });
  expect(await widgetsOf("production", freeAppleId)).toMatchObject({
    bundleIdentifier: "com.invoyer.harness.free.widgets",
    groupIdentifier: "group.com.invoyer.harness.free",
  });
  expect(production.enableAndroid).toBeUndefined();
  expect(production.widgets.every(({ android }) => android === null)).toBe(true);
  // Titles and names are in the props of the other two.
  expect(
    production.widgets.flatMap(({ name, ios }) =>
      ios.supportedFamilies.some((family) => family.startsWith("accessory")) ? [name] : [],
    ),
  ).toEqual(["LockScreen"]);
});
