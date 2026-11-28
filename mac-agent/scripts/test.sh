#!/bin/sh
# Run the AgentCore tests with filtered output.
#
# With Command Line Tools only (no Xcode), cold `swift test` builds sometimes fail
# with "plugin for module 'TestingMacros' not found" (a toolchain flake, seen with
# Swift 6.4 / swiftbuild). A warm rerun always succeeds, so retry once only for
# that specific error. `--build-system native` is not a workaround: it can't
# find the Testing module at all under CLT.
set -u
cd "$(dirname "$0")/.."
log=$(mktemp -t booper-swift-test)
trap 'rm -f "$log"' EXIT

run() { swift test "$@" >"$log" 2>&1; }

if ! run "$@"; then
  if grep -q "plugin for module 'TestingMacros' not found" "$log"; then
    echo "swift test: TestingMacros plugin flake; retrying once" >&2
    run "$@" || { grep -E "error:|✘" "$log" | sort -u; exit 1; }
  else
    grep -E "error:|✘" "$log" | sort -u
    exit 1
  fi
fi
grep -E "✘|Test run with" "$log"
