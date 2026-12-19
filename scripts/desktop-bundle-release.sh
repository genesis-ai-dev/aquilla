#!/usr/bin/env bash
# Keep the pre-retention archive private to this single deployment.
set -euo pipefail
tsx scripts/desktop-bundle-publish.ts production --preflight
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export AQUILLA_RELEASE_ARCHIVE="${AQUILLA_RELEASE_ARCHIVE:-$work/bundle.tar.gz}"
npm run deploy:aquilla:spa
npm run deploy:aquilla:api
bash scripts/tag-release.sh
tsx scripts/desktop-bundle-publish.ts production --dist dist-desktop
