/** What the phone app is called, by `APP_VARIANT`. Its Expo config and the scripts that build it read it. */
export const MOBILE_APP_NAMES = {
  development: "Resolver Dev",
  preview: "Resolver Preview",
  production: "Resolver",
} as const;

/** What `expo prebuild` calls the Xcode project, its scheme and the `.app` of an app with this name. */
export const iosProjectName = (appName: string) => appName.replace(/[^A-Za-z0-9]/g, "");
