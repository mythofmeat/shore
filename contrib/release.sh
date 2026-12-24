#!/usr/bin/env bash
set -euo pipefail
shopt -s inherit_errexit

cd "$(dirname "$0")/.."

usage="usage: contrib/release.sh patch|minor|major [NOTES_FILE]   put the next version on dev and open its release pull request
       contrib/release.sh version                        print the version the files name
       contrib/release.sh check                          fail unless that version is newer than every release"

die() {
  printf '%s%s\n' "${GITHUB_ACTIONS:+::error::}" "$*" >&2
  exit 1
}

named() {
  sed -n 's/^  "version": "\(.*\)",$/\1/p' daemon/package.json desktop/package.json
  sed -n 's/^pkgver=//p' contrib/arch/PKGBUILD
  sed -n 's/^Version: *//p' contrib/fedora/shore.spec
}

version() {
  local all one
  all=$(named)
  one=$(sort -u <<<"$all")
  if ! [[ $one =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || [ "$(wc -l <<<"$all")" -ne 4 ]; then
    die "daemon/package.json, desktop/package.json, contrib/arch/PKGBUILD and contrib/fedora/shore.spec must all name the same version, and they name: ${all//$'\n'/ }"
  fi
  printf '%s\n' "$one"
}

released() {
  local tags last
  tags=$(git ls-remote --tags origin 'v*')
  last=$(sed -nE 's|.*refs/tags/v([0-9]+\.[0-9]+\.[0-9]+)$|\1|p' <<<"$tags" | sort -V | tail -n 1)
  [ -n "$last" ] || die "origin has no release tags"
  printf '%s\n' "$last"
}

check() {
  local new last
  new=$(version)
  last=$(released)
  if [ "$new" = "$last" ] || [ "$(printf '%s\n' "$new" "$last" | sort -V | tail -n 1)" != "$new" ]; then
    die "main only takes releases: v$new isn't newer than v$last. Run contrib/release.sh on dev to put the next version there."
  fi
  echo "v$new follows v$last."
}

write_version() {
  sed -i "s/^  \"version\": \".*\",$/  \"version\": \"$1\",/" daemon/package.json desktop/package.json
  sed -i -e "s/^pkgver=.*/pkgver=$1/" -e "s/^pkgrel=.*/pkgrel=1/" contrib/arch/PKGBUILD
  sed -i -e "s/^\(Version: *\).*/\1$1/" -e "s/^\(Release: *\)[0-9]*/\11/" contrib/fedora/shore.spec
  [ "$(version)" = "$1" ] || die "not every version file moved to $1"
}

section() {
  local lines
  lines=$(git log --no-merges --reverse --format=%s "origin/main..HEAD" | sed -nE "s/^($2)(\([^)]*\))?!?: /- /p")
  [ -z "$lines" ] || printf '## %s\n\n%s\n\n' "$1" "$lines"
}

open_release() {
  local bump=$1 notes=${2:-} current last new major minor patch url
  [ "$(git symbolic-ref -q --short HEAD)" = dev ] || die "releases are opened from dev"
  [ -z "$(git status --porcelain --untracked-files=no)" ] || die "dev has uncommitted changes"
  [ -z "$notes" ] || [ -s "$notes" ] || die "$notes is missing or empty"
  git fetch -q origin dev main
  git merge-base --is-ancestor origin/dev HEAD || die "dev is behind origin/dev; pull first"
  git merge-base --is-ancestor origin/main HEAD || die "main has commits that dev lacks; merge main into dev first"
  url=$(gh pr list --base main --head dev --state open --json url --jq '.[].url')
  [ -z "$url" ] || die "a release is already open: $url"

  current=$(version)
  last=$(released)
  IFS=. read -r major minor patch <<<"$last"
  case $bump in
    major) new=$((major + 1)).0.0 ;;
    minor) new=$major.$((minor + 1)).0 ;;
    patch) new=$major.$minor.$((patch + 1)) ;;
  esac
  if [ -z "$notes" ]; then
    notes=$(mktemp)
    { section New 'feat|ux|perf'; section Fixed fix; } >"$notes"
    [ -s "$notes" ] || echo "Maintenance only: nothing in Shore works differently." >"$notes"
  fi
  if [ "$current" != "$new" ]; then
    write_version "$new"
    git commit -qam "chore(release): v$new"
  fi
  git push -q origin dev
  gh pr create --base main --head dev --title "v$new" --body-file "$notes"
}

case ${1:-} in
  version) version ;;
  check) check ;;
  patch | minor | major) open_release "$@" ;;
  *)
    printf '%s\n' "$usage" >&2
    exit 2
    ;;
esac
