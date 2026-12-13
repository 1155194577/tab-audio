#!/usr/bin/env bash
# Cloudflare Workers Builds only runs `npm run build`; there it also builds the
# Rust/WASM app into dist/ so `wrangler deploy` / `wrangler preview` can upload it.
set -euo pipefail

[ "${WORKERS_CI:-}" = "1" ] || exit 0

TRUNK_VERSION=0.21.14

export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
if ! command -v cargo >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs |
    sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path
fi
rustup target add wasm32-unknown-unknown

if ! trunk --version 2>/dev/null | grep -q "$TRUNK_VERSION"; then
  mkdir -p "$HOME/.local/bin"
  curl -sSfL "https://github.com/trunk-rs/trunk/releases/download/v$TRUNK_VERSION/trunk-x86_64-unknown-linux-gnu.tar.gz" |
    tar -xz -C "$HOME/.local/bin" trunk
fi

rm -rf dist
trunk build --release --locked
test -f dist/index.html
