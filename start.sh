#!/usr/bin/env sh
# Start Q2 Transfer on Linux or macOS.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Get the LTS version from https://nodejs.org and try again."
  exit 1
fi
if [ ! -d node_modules ]; then
  echo "Installing for the first time, this takes a minute..."
  npm install --no-fund --no-audit || exit 1
fi
exec npm start -- "$@"
