#!/usr/bin/env bash
# Merge new TailRemote commits into the current branch.
#
#   scripts/sync-upstream.sh --check      list what upstream has that we do not; changes no files
#   scripts/sync-upstream.sh              merge upstream's main branch
#   scripts/sync-upstream.sh v2.6.0       merge one upstream version
#
# Upstream is never merged directly, because every renamed line would conflict. Each version first becomes a commit
# with our names (rename-from-upstream.py), and that commit is what gets merged. Its Upstream-Commit line is how the
# next run finds the previous one. Merge the resulting pull request with a merge commit: squash and rebase drop the link.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

URL=${UPSTREAM_URL:-https://github.com/LewisOrton/tailremote}
CHECK=
if [ "${1:-}" = --check ]; then CHECK=1; shift; fi
REF=${1:-main}

if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  echo 'This clone has no full history. Run: git fetch --unshallow' >&2; exit 1
fi
# --no-tags: upstream's v2.x tags must not mix with our release tags.
git fetch --quiet --no-tags "$URL" "$REF"
new=$(git rev-parse 'FETCH_HEAD^{commit}')

previous=$(git log -1 --format=%H --grep='^Upstream-Commit: ' HEAD)
[ -n "$previous" ] || { echo 'No earlier upstream commit in this history.' >&2; exit 1; }

if git merge-base --is-ancestor "$new" HEAD; then
  echo "Up to date with upstream $REF ($(git rev-parse --short "$new"))."; exit 0
fi
echo "New upstream commits:"
git --no-pager log --oneline --no-merges "HEAD..$new"
[ -z "$CHECK" ] || exit 0

git diff --quiet HEAD || { echo 'Commit or stash your changes first.' >&2; exit 1; }

work=$(mktemp -d)
trap 'git worktree remove --force "$work/tree" 2>/dev/null || true; rm -rf "$work"' EXIT
git worktree add --quiet --detach "$work/tree" "$new"
python3 scripts/rename-from-upstream.py "$work/tree"
git -C "$work/tree" add -A
renamed=$(git commit-tree "$(git -C "$work/tree" write-tree)" -p "$previous" -p "$new" \
  -m "TailRemote $REF with RemoteApp names" -m "Upstream-Commit: $new")

git merge --no-ff -m "Merge TailRemote $REF ($(git rev-parse --short "$new"))" "$renamed" || {
  echo 'Resolve the conflicts above, then run: git merge --continue' >&2; exit 1
}
