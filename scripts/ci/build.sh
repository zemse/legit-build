#!/usr/bin/env bash
# legit.build CI: run one recipe and write ci-out/result.json (BuildResult) + ci-out/build.log.
# Usage: scripts/ci/build.sh <project> <tag> <osArch>   e.g. github/ethereum/go-ethereum v1.17.9 linux/amd64
# Runs in the current directory: the recipe works in ./ci-work, outputs land in ./ci-out.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=scripts/ci/lib.sh
. "$ROOT/scripts/ci/lib.sh"

PROJECT="${1:?usage: build.sh <project> <tag> <osArch>}"
TAG="${2:?usage: build.sh <project> <tag> <osArch>}"
OS_ARCH="${3:?usage: build.sh <project> <tag> <osArch>}"
valid_tag "$TAG" || die "bad tag: $TAG"
DIR="$(recipe_dir "$PROJECT" "$ROOT")"
META="$DIR/meta.json"

ART_PATH="$(jq -r '.artifactPath' "$META")"
[[ "$ART_PATH" =~ ^artifact/[A-Za-z0-9._/-]+$ ]] && [[ "$ART_PATH" != *..* ]] || die "bad artifactPath: $ART_PATH"
jq -e --arg a "$OS_ARCH" '(.osArch | index($a)) != null' "$META" >/dev/null || die "$PROJECT has no $OS_ARCH build"
HOST_ARCH="$(uname -m)"
case "$OS_ARCH:$HOST_ARCH" in
linux/amd64:x86_64 | linux/arm64:aarch64 | linux/arm64:arm64) ;;
*) jq -e '.archIndependent == true' "$META" >/dev/null || die "$OS_ARCH cannot build on a $HOST_ARCH host" ;;
esac

OUT="$PWD/ci-out"
WORK="$PWD/ci-work"
rm -rf "$OUT" "$WORK"
mkdir -p "$OUT" "$WORK"
LOG="$OUT/build.log"

COMMIT="$(resolve_commit "$PROJECT" "$TAG")"
RECIPE_COMMIT="${GITHUB_SHA:-$(git -C "$ROOT" rev-parse HEAD)}"

echo "building $PROJECT $TAG ($COMMIT) for $OS_ARCH"
set +e
(cd "$WORK" && bash "$DIR/recipe.sh" "$TAG") 2>&1 | tee "$LOG"
RC="${PIPESTATUS[0]}"
set -e
[ "$RC" -eq 0 ] || die "recipe exited $RC"

[ -f "$WORK/$ART_PATH" ] && [ ! -L "$WORK/$ART_PATH" ] || die "recipe did not produce $ART_PATH"
TC="$(grep -E '^toolchainHash=' "$LOG" | tail -1 | cut -d= -f2 | tr -d '[:space:]')"
TC="${TC#sha256:}"
[[ "$TC" =~ ^[0-9a-f]{64}$ ]] || die "recipe printed no toolchainHash=<sha256>"

# Runner CPU model: build scripts that probe the host CPU make hashes differ across runner types.
CPU="$(grep -m1 '^model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2- | sed 's/^ *//' || true)"
ENVIRONMENT="github-actions ${ImageOS:-local}/${ImageVersion:-unknown} $HOST_ARCH${CPU:+ ($CPU)}"
jq -n \
	--arg project "$PROJECT" \
	--arg tag "$TAG" \
	--arg sourceCommit "$COMMIT" \
	--arg recipeRepoCommit "$RECIPE_COMMIT" \
	--arg osArch "$OS_ARCH" \
	--arg artifactHash "sha256:$(sha256_file "$WORK/$ART_PATH")" \
	--arg toolchainHash "sha256:$TC" \
	--arg buildLogSha256 "sha256:$(sha256_file "$LOG")" \
	--arg environment "$ENVIRONMENT" \
	'{ project: $project, version: $tag, tag: $tag, sourceCommit: $sourceCommit,
	   recipeRepoCommit: $recipeRepoCommit, osArch: $osArch, artifactHash: $artifactHash,
	   toolchainHash: $toolchainHash, buildLogSha256: $buildLogSha256, environment: $environment }' \
	>"$OUT/result.json"
cat "$OUT/result.json"
