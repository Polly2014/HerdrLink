#!/bin/sh
set -eu

install_herdrlink() (
  version=1.0.0-rc.8
  digest=a95eb65e8e3c7ee4a581c4ff82c51a1566489310ba484fa5ad51db5d14d44e1f
  url="https://github.com/Polly2014/HerdrLink/releases/download/v$version/herdrlink-$version.tgz"
  for tool in node npm herdr curl; do
    command -v "$tool" >/dev/null || { echo "Missing $tool on PATH." >&2; exit 1; }
  done
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' ||
    { echo 'Node.js 20 or later is required.' >&2; exit 1; }
  temp=$(mktemp -d "${TMPDIR:-/tmp}/herdrlink.XXXXXXXX")
  package="$temp/herdrlink.tgz"
  trap 'rm -f "$package"; rmdir "$temp"' EXIT
  if [ -n "${HERDRLINK_ARCHIVE:-}" ]; then
    cp "$HERDRLINK_ARCHIVE" "$package"
  else
    curl --proto '=https' --proto-redir '=https' -fsSL --max-time 90 "$url" -o "$package"
  fi
  node -e '
    const data = require("node:fs").readFileSync(process.argv[1]);
    const actual = require("node:crypto").createHash("sha256").update(data).digest("hex");
    if (actual !== process.argv[2]) { console.error("SHA-256 mismatch."); process.exit(1); }
  ' "$package" "$digest"
  npm install --global --include=optional --ignore-scripts --no-audit --no-fund "$package"
  prefix=$(npm prefix -g)
  bin="$prefix/bin/herdrlink"
  actual=$("$bin" --version)
  [ "$actual" = "$version" ] || { echo 'Version verification failed.' >&2; exit 1; }
  echo "Installed HerdrLink $version."
  if [ "$(command -v herdrlink || true)" = "$bin" ]; then
    echo 'Run: herdrlink'
  else
    printf 'Run: "%s"\n' "$bin"
  fi
)

install_herdrlink
