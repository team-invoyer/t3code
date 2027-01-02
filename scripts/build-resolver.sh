#!/bin/sh
# Builds Resolver's Mac app under a version of its own: T3's release it is based on, then the time
# of the build in UTC. Without it two builds look the same to every computer that compares them.
set -eu
cd "$(dirname "$0")/.."

# T3's own manifests stay one release behind, so this is raised by hand with every T3 update.
t3_release=0.1.18

T3CODE_DESKTOP_VERSION="$t3_release-r$(date -u +%Y%m%d%H%M)"
PATH="$PWD/node_modules/.bin:$PATH"
export T3CODE_DESKTOP_VERSION PATH
printf 'Building Resolver %s\n' "$T3CODE_DESKTOP_VERSION"
exec vp run dist:desktop:dmg:arm64
