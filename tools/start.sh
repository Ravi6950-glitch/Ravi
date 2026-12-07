#!/bin/sh
# The container entrypoint for both services.
#
# This exists because Render (and Railway) run the Docker command WITHOUT a
# shell. A command written as "node a.js && node b.js" is therefore handed to
# node as argv — node runs a.js with "&&" and the rest as arguments it ignores,
# the first program exits 0, and the container stops with nothing else run.
# That failed silently on Render: preflight printed its warnings, the migration
# never ran, and the only clue was "Application exited early" rather than a
# non-zero status. Keep the chaining here, in a real shell, and keep "&&" out
# of every dockerCommand.
set -e

case "$1" in
  web)
    node tools/preflight.js --web
    node packages/db/migrate.js
    # exec so the server replaces this shell and receives SIGTERM directly:
    # without it the shell is PID 1 and the platform's shutdown signal never
    # reaches the server, so every deploy would hard-kill in-flight requests.
    exec node apps/web/src/server.js
    ;;
  voice)
    node tools/preflight.js --voice
    exec node apps/voice/src/server.js
    ;;
  *)
    echo "usage: start.sh web|voice" >&2
    exit 2
    ;;
esac
