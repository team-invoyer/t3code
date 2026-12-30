#!/usr/bin/env bash
# Builds Resolver on this Mac and installs it on an iPhone:
#   vp run ios:phone "<device name>"
# With T3CODE_IOS_TEAM_ID it signs for that paid Apple team. Without, for the free Apple ID that
# Xcode knows: no alerts, and Apple stops the app after 7 days.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "${1:-}" ]; then
  echo "Name the iPhone: vp run ios:phone \"<device name>\"" >&2
  xcrun devicectl list devices
  exit 1
fi
device="$1"

case "$(pwd -P)" in
  *[[:space:]]*)
    echo "This checkout's path has a space, which breaks CocoaPods. Build from a path without one." >&2
    exit 1
    ;;
esac

# Without the repository's patch, pod install rewrites Info.plist files of other projects.
for script in helpers new_architecture; do
  if ! grep -q 'find "#{' "node_modules/react-native/scripts/cocoapods/$script.rb"; then
    echo "React Native is not patched here. Run vp i first." >&2
    exit 1
  fi
done

# CocoaPods dies without UTF-8, which an agent's shell does not set.
export APP_VARIANT=production EXPO_NO_GIT_STATUS=1 LANG="${LANG:-en_US.UTF-8}"
expo=node_modules/.bin/expo

if [ -n "${T3CODE_IOS_TEAM_ID:-}" ]; then
  export T3CODE_IOS_PERSONAL_TEAM=0
  "$expo" prebuild --clean --platform ios
  xcodebuild -workspace ios/Resolver.xcworkspace -scheme Resolver -configuration Release \
    -destination "platform=iOS,name=$device" -derivedDataPath ios/build \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
  xcrun devicectl device install app --device "$device" \
    ios/build/Build/Products/Release-iphoneos/Resolver.app
else
  export T3CODE_IOS_PERSONAL_TEAM=1
  export T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.invoyer.harness.free
  "$expo" prebuild --clean --platform ios
  # Expo signs with the certificate of the free Apple ID and lets Xcode make the profile.
  "$expo" run:ios --device "$device" --configuration Release --no-bundler
fi
