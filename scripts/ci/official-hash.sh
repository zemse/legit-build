#!/usr/bin/env bash
# legit.build CI: print "sha256:<hex>" of the published release artifact a recipe targets.
# Usage: scripts/ci/official-hash.sh <project> <tag> <commit>
# Reads meta.json "official": { url, path } (release asset, archive or raw file) or { image, path }
# (file inside a Docker image). Exit 2: no official target, or the asset does not exist.
# Only the linux/amd64 artifact is fetched; callers compare it against linux/amd64 builds only.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=scripts/ci/lib.sh
. "$ROOT/scripts/ci/lib.sh"

PROJECT="${1:?usage: official-hash.sh <project> <tag> <commit>}"
TAG="${2:?usage: official-hash.sh <project> <tag> <commit>}"
COMMIT="${3:?usage: official-hash.sh <project> <tag> <commit>}"
valid_tag "$TAG" || die "bad tag: $TAG"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "commit must be 40 hex: $COMMIT"
# OFFICIAL_META points at another meta.json (testing a template before it lands in recipes/).
META="${OFFICIAL_META:-$(recipe_dir "$PROJECT" "$ROOT")/meta.json}"

no_target() { echo "$*" >&2; exit 2; }
[ "$(jq -r '.target // "none"' "$META")" = official ] || no_target "$PROJECT: target is not official"

VERSION="${TAG#v}"
expand() {
	local s="$1"
	s="${s//\{tag\}/$TAG}"
	s="${s//\{version\}/$VERSION}"
	s="${s//\{commit\}/$COMMIT}"
	s="${s//\{commit8\}/${COMMIT:0:8}}"
	printf '%s' "$s"
}
URL="$(expand "$(jq -r '.official.url // empty' "$META")")"
IMAGE="$(expand "$(jq -r '.official.image // empty' "$META")")"
INNER="$(expand "$(jq -r '.official.path // empty' "$META")")"
[[ "$INNER" != *..* ]] || die "bad official.path: $INNER"
[ -n "$IMAGE" ] || [[ "$INNER" != /* ]] || die "official.path must be relative: $INNER"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
X="$TMP/x"
mkdir -p "$X"

# The single regular file matching $1 (a glob relative to $X), or die.
pick() {
	local -a hits
	shopt -s nullglob
	# shellcheck disable=SC2206
	hits=("$X"/$1)
	shopt -u nullglob
	[ "${#hits[@]}" -eq 1 ] || die "expected one file matching $1, found ${#hits[@]}"
	[ -f "${hits[0]}" ] && [ ! -L "${hits[0]}" ] || die "$1 is not a regular file"
	printf '%s' "${hits[0]}"
}

if [ -n "$URL" ]; then
	[[ "$URL" =~ ^https:// ]] || die "official.url must be https: $URL"
	BASE="${URL%%\?*}"
	DL="$TMP/download"
	CODE="$(curl -sSL --retry 3 --retry-delay 5 -o "$DL" -w '%{http_code}' "$URL" || true)"
	[ "$CODE" = 404 ] && no_target "asset not found: $URL"
	[ "$CODE" = 200 ] || die "download failed (HTTP $CODE): $URL"
	case "$BASE" in
	*.tar.gz | *.tgz) tar -xzf "$DL" -C "$X" ;;
	*.tar.xz) tar -xJf "$DL" -C "$X" ;;
	*.zip) unzip -q "$DL" -d "$X" ;;
	*)
		[ -z "$INNER" ] || die "official.path set but $BASE is not an archive"
		mv "$DL" "$X/file"
		INNER=file
		;;
	esac
	[ -n "$INNER" ] || die "official.path required for archive $BASE"
	FILE="$(pick "$INNER")"
elif [ -n "$IMAGE" ]; then
	[ -n "$INNER" ] || die "official.path required for image $IMAGE"
	if ! docker pull --quiet --platform linux/amd64 "$IMAGE" 2>"$TMP/pull.err" >&2; then
		cat "$TMP/pull.err" >&2
		# Only a missing tag means "no official artifact"; rate limits and outages are errors.
		grep -qiE 'manifest unknown|not found' "$TMP/pull.err" && no_target "image not found: $IMAGE"
		die "docker pull failed: $IMAGE"
	fi
	# docker cp takes no globs, so stream the filesystem and keep only the matching members.
	CID="$(docker create --platform linux/amd64 "$IMAGE")"
	trap 'docker rm -f "$CID" >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
	WILD=()
	tar --version 2>/dev/null | grep -q 'GNU tar' && WILD=(--wildcards)
	docker export "$CID" | tar -x -C "$X" ${WILD[@]+"${WILD[@]}"} "${INNER#/}" ||
		die "$INNER not found in $IMAGE"
	FILE="$(pick "${INNER#/}")"
else
	die "$PROJECT: target official but no official.url or official.image"
fi

echo "sha256:$(sha256_file "$FILE")"
