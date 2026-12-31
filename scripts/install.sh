#!/bin/sh
# Install or update OpenResearchStudio for the current user on Linux or macOS.
#
#   sh install.sh                    install the latest release
#   sh install.sh --version 0.23.0   install a specific release
#   sh install.sh --wheel FILE       install a wheel you already have
#   sh install.sh --no-modify-path   do not add the `ors` command to your shell's PATH
#
# No administrator rights are needed. Your projects and settings are not touched.
set -eu

REPO="samosa-ai-com/OpenResearchStudio"
VERSION=""
WHEEL=""
MODIFY_PATH=1

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

sha256_of() {
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1
  elif have shasum; then shasum -a 256 "$1" | cut -d' ' -f1
  else fail "Need sha256sum or shasum to check the download."; fi
}

# Download the release's wheel and SHA256SUMS into $1.
download_release() {
  if have gh && gh auth status >/dev/null 2>&1; then
    if [ -n "$VERSION" ]; then set -- "$1" "v$VERSION"; else set -- "$1"; fi
    dir="$1"; shift
    gh release download "$@" --repo "$REPO" --dir "$dir" --pattern '*.whl' --pattern SHA256SUMS ||
      fail "Could not download the release. Check that it exists and that you have access to $REPO."
    return
  fi
  have curl || fail "Need curl, or the GitHub CLI (https://cli.github.com), to download."
  if [ -n "$VERSION" ]; then base="https://github.com/$REPO/releases/download/v$VERSION"
  else base="https://github.com/$REPO/releases/latest/download"; fi
  curl -fsSL "$base/SHA256SUMS" -o "$1/SHA256SUMS" ||
    fail "Could not download the release. Check your network connection and that the release exists (or run 'gh auth login' if rate-limited)."
  name="$(sed -n 's/^[0-9a-f]\{64\}  \(openresearchstudio-[0-9A-Za-z.]*-py3-none-any\.whl\)$/\1/p' "$1/SHA256SUMS" | head -n 1)"
  [ -n "$name" ] || fail "The release's SHA256SUMS file does not list a wheel."
  curl -fsSL "$base/$name" -o "$1/$name" || fail "Could not download $name."
}

# Everything runs from here, so that `... | sh` reads the whole script before starting.
main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --version) [ $# -ge 2 ] || fail "--version needs a value"; VERSION="${2#v}"; shift 2 ;;
      --wheel) [ $# -ge 2 ] || fail "--wheel needs a file"; WHEEL="$2"; shift 2 ;;
      --no-modify-path) MODIFY_PATH=0; shift ;;
      -h | --help) sed -n '2,9s/^# \{0,1\}//p' "$0"; exit 0 ;;
      *) fail "Unknown option: $1" ;;
    esac
  done

  if [ -z "$WHEEL" ]; then
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    trap 'exit 1' INT TERM
    say "Downloading OpenResearchStudio..."
    download_release "$TMP"
    WHEEL="$(find "$TMP" -name 'openresearchstudio-*.whl' | head -n 1)"
    [ -n "$WHEEL" ] || fail "The release does not contain a wheel."
    expected="$(sed -n "s/^\([0-9a-f]\{64\}\)  $(basename "$WHEEL")\$/\1/p" "$TMP/SHA256SUMS" | head -n 1)"
    [ -n "$expected" ] && [ "$(sha256_of "$WHEEL")" = "$expected" ] ||
      fail "Checksum does not match. Nothing was installed."
  fi
  [ -f "$WHEEL" ] || fail "File not found: $WHEEL"

  if ! have uv; then
    PATH="$HOME/.local/bin:$PATH"; export PATH
  fi
  if ! have uv; then
    say "Installing uv, which manages Python for OpenResearchStudio..."
    have curl || fail "Need curl to install uv. See https://docs.astral.sh/uv/"
    curl -LsSf https://astral.sh/uv/install.sh | sh
    have uv || fail "uv was installed but could not be found. Open a new terminal and run this again."
  fi

  say "Installing OpenResearchStudio..."
  uv tool install --python 3.12 --force "$WHEEL"

  BIN="$(uv tool dir --bin)"
  "$BIN/ors" --version
  case ":$PATH:" in
    *":$BIN:"*) ;;
    *) if [ "$MODIFY_PATH" = 1 ]; then uv tool update-shell || true; fi ;;
  esac

  say ""
  say "Done. Open a new terminal, then:"
  say "  ors start              start the app and open it in your browser"
  say "  ors service install    start it automatically when you log in"
  say "  ors doctor             check for optional tools"
}

main "$@"
