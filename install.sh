#!/bin/sh
# Installs nzshm-mapchart on Linux or macOS and registers it with Claude Code.
#
#   curl -fsSL https://github.com/GNS-Science/nzshm-mapchart-mcp/releases/latest/download/install.sh | sh
#
# Options (after "sh -s --" when piped):
#   --version <tag>   install this release (e.g. v0.1.0-rc1) instead of the latest
#   --archive <file>  install from a local archive instead of downloading
#   --uninstall       remove the app and its registration
#
# Re-running it updates the app. The app goes into ~/.local/share/nzshm-mapchart (or
# $XDG_DATA_HOME/nzshm-mapchart).

set -eu

REPO="GNS-Science/nzshm-mapchart-mcp"
NAME="nzshm-mapchart"
DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$NAME"

version="${NZSHM_MAPCHART_VERSION:-}"
archive=""
uninstall=false

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --version) [ $# -ge 2 ] || die "--version needs a tag"; version="$2"; shift 2 ;;
    --archive) [ $# -ge 2 ] || die "--archive needs a file"; archive="$2"; shift 2 ;;
    --uninstall) uninstall=true; shift ;;
    -h | --help) say "Usage: install.sh [--version <tag>] [--archive <file>] [--uninstall]"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

# claude on the PATH, or where the native installer puts it (not on the PATH until a new shell).
CLAUDE=""
if command -v claude > /dev/null 2>&1; then
  CLAUDE=claude
elif [ -x "$HOME/.local/bin/claude" ]; then
  CLAUDE="$HOME/.local/bin/claude"
fi
has_claude() { [ -n "$CLAUDE" ]; }

# Removes the user-scope registration, if there is one.
unregister() {
  if has_claude; then
    "$CLAUDE" mcp remove --scope user "$NAME" > /dev/null 2>&1 || true
  fi
}

if [ "$uninstall" = true ]; then
  unregister
  rm -rf "$DIR"
  say "Removed $DIR and the Claude Code registration of $NAME."
  exit 0
fi

# 1. OS and architecture.
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=mac ;;
  *) die "unsupported OS $(uname -s). On Windows, use install.ps1." ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "unsupported architecture $(uname -m)." ;;
esac
# A shell running under Rosetta reports x86_64 on Apple Silicon.
if [ "$os" = mac ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi
asset="$NAME-$os-$arch.tar.gz"

# 2. Download.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

if [ -n "$archive" ]; then
  [ -f "$archive" ] || die "no such file: $archive"
  say "Installing from $archive"
else
  if [ -n "$version" ]; then
    url="https://github.com/$REPO/releases/download/$version/$asset"
  else
    url="https://github.com/$REPO/releases/latest/download/$asset"
  fi
  say "Downloading $url"
  archive="$tmp/$asset"
  if command -v curl > /dev/null 2>&1; then
    curl -fL --progress-bar -o "$archive" "$url" || die "download failed."
  elif command -v wget > /dev/null 2>&1; then
    wget -q --show-progress -O "$archive" "$url" || die "download failed."
  else
    die "needs curl or wget."
  fi
fi

# 3. Unpack next to the install folder, then swap it in.
new="$DIR.new"
rm -rf "$new"
mkdir -p "$new"
if [ "$os" = linux ]; then
  # The Linux archive has one top-level folder, nzshm-mapchart-linux-<arch>/.
  tar -xzf "$archive" -C "$new" --strip-components=1 || { rm -rf "$new"; die "could not unpack $archive."; }
  bin="$DIR/$NAME"
  check="$new/$NAME"
else
  # The macOS archive has nzshm-mapchart.app at its top.
  tar -xzf "$archive" -C "$new" || { rm -rf "$new"; die "could not unpack $archive."; }
  bin="$DIR/$NAME.app/Contents/MacOS/$NAME"
  check="$new/$NAME.app/Contents/MacOS/$NAME"
  # curl doesn't set the quarantine attribute, but a browser download would.
  xattr -dr com.apple.quarantine "$new" 2>/dev/null || true
fi
[ -x "$check" ] || { rm -rf "$new"; die "$asset has no $NAME binary where expected."; }
rm -rf "$DIR"
mv "$new" "$DIR"
say "Installed into $DIR"

# 4. Register with Claude Code.
# On Linux, the unpacked chrome-sandbox isn't SUID root, and Ubuntu 24.04 and later block the
# user-namespace sandbox for unpacked apps (AppArmor), so Electron would abort at start.
# The app only loads its own pages, so it runs without the Chromium sandbox.
if [ "$os" = linux ]; then
  set -- "$bin" --no-sandbox
  hint="\"$bin\" --no-sandbox"
else
  set -- "$bin"
  hint="\"$bin\""
fi

if has_claude; then
  unregister
  "$CLAUDE" mcp add --scope user "$NAME" -- "$@" > /dev/null || die "claude mcp add failed."
  say "Registered with Claude Code as the user-scope MCP server $NAME."
  say "Restart Claude Code to use it."
else
  say ""
  say "Claude Code (claude) isn't on your PATH, so the app isn't registered yet."
  say "Install Claude Code (https://code.claude.com/docs/en/setup):"
  say "  curl -fsSL https://claude.ai/install.sh | bash"
  say "then register the app with:"
  say "  claude mcp add --scope user $NAME -- $hint"
  say "Or, in the VS Code extension, add it with /mcp in the chat panel: a user-scope stdio server"
  say "named $NAME, command $bin$( [ "$os" = linux ] && printf ', argument --no-sandbox' )."
fi
