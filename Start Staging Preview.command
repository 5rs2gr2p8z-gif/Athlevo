#!/bin/bash
# Double-click to run the Athlevo app on this Mac, connected to the staging database only.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install the LTS version from https://nodejs.org, then double-click this file again."
  read -r -p "Press Enter to close." _
  exit 1
fi
node scripts/local-staging.mjs
read -r -p "Preview stopped. Press Enter to close." _
