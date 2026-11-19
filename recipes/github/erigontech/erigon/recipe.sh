#!/usr/bin/env bash
# legit.build recipe — Erigon (erigontech). Builds via Erigon's own Dockerfile and extracts
# the binary (exactly what the release's buildx step does), on a fixed builder image.
# Usage: recipe.sh <tag>   e.g. recipe.sh v3.8.1
# Produces: ./artifact/erigon   Prints: toolchainHash=<sha256>
# NOTE: rebuilders who clone the tag the same way agree on the Go code + version strings. libmdbx
# (mdbx-go module, compiled via cgo) bakes __DATE__ " " __TIME__ into mdbx.c when MDBX_BUILD_TIMESTAMP
# is unset (mdbx-go#261 is open); we set SOURCE_DATE_EPOCH to the commit time in the builder stage,
# which gcc honours for __DATE__/__TIME__. Not yet confirmed by two independent builds. See meta.json.
set -euo pipefail
command -v docker >/dev/null || { echo "ERROR: docker required" >&2; exit 3; }
TAG="${1:?usage: recipe.sh <tag>}"; VER="${TAG#v}"
OUT="$PWD/artifact"; mkdir -p "$OUT"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
git clone --depth 1 --branch "$TAG" --recurse-submodules https://github.com/erigontech/erigon "$WORK/src"
cd "$WORK/src"
BUILDER="golang:1.27.3-bookworm@sha256:dc0963f32053e4bc451d24d87e3892d42d01021b61f093e98eb95c0352bb84b0"   # erigon's Dockerfile still apt-installs g++/libc6-dev from live bookworm on top
BASE="debian:12-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc"   # runtime stage only, not in the binary
SDE="$(git log -1 --format=%ct)"
# Pin the mdbx.c __DATE__/__TIME__ to the commit time (gcc reads SOURCE_DATE_EPOCH).
awk -v sde="$SDE" '{ print } /^FROM .* AS builder *$/ { print "ENV SOURCE_DATE_EPOCH=" sde }' Dockerfile > Dockerfile.sde
mv Dockerfile.sde Dockerfile
grep -q "^ENV SOURCE_DATE_EPOCH=$SDE" Dockerfile || echo "WARN: no builder stage found in Dockerfile; mdbx build timestamp is not pinned" >&2
export DOCKER_BUILDKIT=1
docker build . -t legit-erigon \
  --build-arg BUILDER_IMAGE="$BUILDER" \
  --build-arg TARGET_BASE_IMAGE="$BASE" \
  --build-arg BINARIES=erigon \
  --build-arg VERSION="$VER"
cid="$(docker create legit-erigon)"; docker cp "$cid:/usr/local/bin/erigon" "$OUT/erigon"; docker rm "$cid" >/dev/null
echo "toolchainHash=$(printf '%s' "$BUILDER|GOAMD64=v2|GOEXPERIMENT=jsonv2|tags=nosqlite,noboltdb|SOURCE_DATE_EPOCH=$SDE" | sha256sum | cut -d' ' -f1)"
