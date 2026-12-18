#!/usr/bin/env bash
# legit.build recipe — ethrex (lambdaclass). Rust L1 node binary.
# Usage: recipe.sh <tag>   e.g. recipe.sh v30.0.1
# Produces: ./artifact/ethrex   Prints: toolchainHash=<sha256>
# Builds in ubuntu:22.04 (gcc 11.4.0 compiles the vendored RocksDB C++, baked into the binary),
# with HOME=/home/runner so the unremapped CARGO_HOME / rust-sysroot paths converge across rebuilders.
set -euo pipefail
command -v docker >/dev/null || { echo "ERROR: docker required" >&2; exit 3; }
TAG="${1:?usage: recipe.sh <tag>}"
# jemalloc bakes in the build host's virtual address bits (cpuid); upstream CI hosts give 48 or 57.
LG_VADDR="${LG_VADDR:-48}"; [[ "$LG_VADDR" =~ ^(48|57)$ ]] || { echo "ERROR: LG_VADDR must be 48 or 57" >&2; exit 2; }
IMG="ubuntu:22.04@sha256:076e7bf82319619f28dd0aa9c02ab34b055ad37100395b4f49a2ffba04fb5e11"   # verified 2026-11-04 (gcc 11.4.0; ethrex reproduced bit-for-bit)
OUT="$PWD/artifact"; mkdir -p "$OUT"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
# Ubuntu archive as of the tag's commit, so gcc/clang/cmake do not float with the live archive.
git clone -q --depth 1 --branch "$TAG" --no-checkout --filter=tree:0 https://github.com/lambdaclass/ethrex "$WORK/meta"
SNAP="$(TZ=UTC git -C "$WORK/meta" log -1 --format=%cd --date=format-local:%Y%m%dT%H%M%SZ)"
# Never older than the image: libc6-dev/libssl-dev need the exact libc6/libssl3 it ships, and apt will not downgrade.
docker pull -q --platform linux/amd64 "$IMG" >/dev/null
IMG_SNAP="$(docker image inspect -f '{{.Created}}' "$IMG" | sed -E 's/[-:]//g; s/\..*$//; s/Z$//')Z"
[[ "$SNAP" < "$IMG_SNAP" ]] && SNAP="$IMG_SNAP"
mkdir -p "$WORK/tc"
docker run --rm --platform linux/amd64 -v "$OUT":/out -v "$WORK/tc":/tc "$IMG" bash -euo pipefail -c '
  export DEBIAN_FRONTEND=noninteractive
  echo "Acquire::Retries \"10\";" > /etc/apt/apt.conf.d/80-retries   # snapshot.ubuntu.com returns transient 503s
  apt-get update >/dev/null
  apt-get install -y --no-install-recommends ca-certificates >/dev/null
  sed -i -E "s#^deb http://(archive|security).ubuntu.com/ubuntu/#deb https://snapshot.ubuntu.com/ubuntu/'"$SNAP"'/#" /etc/apt/sources.list
  apt-get update >/dev/null
  apt-get install -y --no-install-recommends curl git build-essential pkg-config libssl-dev cmake clang libclang-dev protobuf-compiler >/dev/null
  export HOME=/home/runner CARGO_HOME=/home/runner/.cargo RUSTUP_HOME=/home/runner/.rustup
  export JEMALLOC_SYS_WITH_LG_VADDR='"$LG_VADDR"'
  mkdir -p /home/runner/work/ethrex && cd /home/runner/work/ethrex
  git config --global --add safe.directory "*"
  git clone --depth 1 --branch '"$TAG"' --recurse-submodules https://github.com/lambdaclass/ethrex ethrex
  cd ethrex
  curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --default-toolchain none   # rust-toolchain.toml pins rustc
  . "$CARGO_HOME/env"
  cargo build --release --bin ethrex    # .cargo/config.toml rustflags (target-cpu=x86-64-v3) apply
  cp target/release/ethrex /out/ethrex
  { rustc --version; gcc --version | head -1; clang --version | head -1; cmake --version | head -1; } > /tc/versions'
TC="$IMG|snapshot=$SNAP|$(tr '\n' '|' < "$WORK/tc/versions")HOME=/home/runner|x86-64-v3|lg-vaddr=$LG_VADDR"
echo "toolchainHash=$(printf '%s' "$TC" | sha256sum | cut -d' ' -f1)"
