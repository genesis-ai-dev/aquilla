#!/usr/bin/env bash
# Versions that are spoken for without a `v*` tag, one per line, for
# RESERVED_VERSIONS (scripts/desktop-release-cut.ts). They are as occupied as a
# tag: a draft release becomes a published release, and an open bump's version
# is the one that gets tagged when it merges. A release cut that reuses one
# replaces a shell users may already be running (AQU-2975).
#
# Needs `gh` signed in (drafts are invisible without a token) and a git remote
# named origin. Both are missing on a developer's machine as often as not, so a
# failure here prints nothing and the caller plans against the tags alone.
set -uo pipefail

{
  # The branch of a bump in flight; the cut workflow deletes it when it merges.
  git ls-remote --heads origin 'refs/heads/desktop-release/*' 2>/dev/null |
    sed 's#.*refs/heads/desktop-release/##'
  # A draft release an earlier run left behind, including one whose tag was removed.
  gh release list --limit 100 --json tagName,isDraft -q '.[] | select(.isDraft) | .tagName' 2>/dev/null
} | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+$' | sort -u
exit 0
