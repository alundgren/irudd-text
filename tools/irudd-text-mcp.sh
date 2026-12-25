#!/bin/bash
set -euo pipefail
launcher="$0"
while [ -L "$launcher" ]; do
  directory="$(cd -P "$(dirname "$launcher")" && pwd)"
  launcher="$(readlink "$launcher")"
  case "$launcher" in /*) ;; *) launcher="$directory/$launcher" ;; esac
done
contents="$(cd -P "$(dirname "$launcher")/../../.." && pwd)"
export ELECTRON_RUN_AS_NODE=1
exec "$contents/MacOS/irudd-text" "$contents/Resources/app/dist/mcp/mcp-shim.mjs" "$@"
