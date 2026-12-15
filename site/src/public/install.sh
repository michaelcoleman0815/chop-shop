#!/bin/bash
# Installs Cutalong on a Mac and lets Claude Code use it:
#
#   curl -fsSL https://cutalong.io/install.sh | bash
#
# It downloads the latest release from GitHub, checks it, puts Cutalong in Applications and opens it. A Cutalong
# already there is kept (it updates itself). Nothing needs a password.
#
# The skill is written by Cutalong, not here: Cutalong writes its skill again at launch wherever it finds its own
# mark, .cutalong.json (src/main/agent-skill.ts), so this leaves the mark and opens the app.
#
# CUTALONG_DIR=<folder> puts the app somewhere other than Applications.

set -euo pipefail

RELEASES='https://github.com/michaelcoleman0815/chop-shop/releases'
# Who signs Cutalong: the Apple developer team every release is signed by.
TEAM='992VVUM37Q'
# The command Claude Code runs, inside the app (since 0.6.0).
COMMAND='Contents/Resources/cli/cutalong.cjs'

tmp=''
trap '[ -z "$tmp" ] || rm -rf "$tmp"' EXIT

say() { printf '%s\n' "$*"; }
stop() {
  printf '%s\n' "$*" >&2
  exit 1
}

# One value from the release's own list of files (electron-builder's latest-mac.yml).
field() { sed -n "s/^$1: *//p" "$tmp/latest.yml" | tr -d "'\"\r" | head -n 1; }

running() { pgrep -f "^$1/Contents/MacOS/Cutalong" >/dev/null 2>&1; }

download() {
  local version file sum got app quiet='-sS'
  tmp=$(mktemp -d)
  curl -fsSL "$RELEASES/latest/download/latest-mac.yml" -o "$tmp/latest.yml" ||
    stop 'Cutalong’s download couldn’t be reached. Check your connection and run this again.'
  version=$(field version)
  file=$(field path)
  sum=$(field sha512)
  [[ "$version" =~ ^[0-9]+(\.[0-9]+)+$ && "$file" =~ ^[A-Za-z0-9._-]+\.zip$ && -n "$sum" ]] ||
    stop 'The latest release doesn’t say what to download. Get Cutalong from https://cutalong.io instead.'

  say "Downloading Cutalong $version"
  [ ! -t 2 ] || quiet='--progress-bar'
  curl -fL "$quiet" "$RELEASES/download/v$version/$file" -o "$tmp/cutalong.zip" ||
    stop 'The download stopped part way. Run this again.'

  got=$(openssl dgst -sha512 -binary "$tmp/cutalong.zip" | openssl base64 -A)
  [ "$got" = "$sum" ] || stop 'The download isn’t the file the release names, so nothing was installed. Run this again.'
  mkdir "$tmp/new"
  ditto -x -k "$tmp/cutalong.zip" "$tmp/new"
  app="$tmp/new/Cutalong.app"
  codesign --verify --deep --strict -R "=anchor apple generic and certificate leaf[subject.OU] = \"$TEAM\"" "$app" 2>/dev/null ||
    stop 'The download isn’t signed by Cutalong’s developer, so nothing was installed.'

  # One too old to have the command steps aside, and comes back if the new one can't take its place.
  mkdir -p "$(dirname "$1")"
  [ ! -e "$1" ] || mv "$1" "$tmp/old.app"
  if ! mv "$app" "$1"; then
    [ ! -e "$tmp/old.app" ] || mv "$tmp/old.app" "$1"
    stop "Cutalong couldn’t be put in $(dirname "$1")."
  fi
  say "Installed Cutalong $version in $(dirname "$1")"
}

main() {
  [ "$(uname -s)" = Darwin ] || stop 'This line is for a Mac. For Windows, see https://cutalong.io'
  [ "$(id -u)" != 0 ] || stop 'Run this without sudo: Cutalong installs for you, not for the whole Mac.'
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ] || stop 'Cutalong needs a Mac with Apple silicon (M1 or later).'
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 14 ] || stop 'Cutalong needs macOS 14 Sonoma or later.'

  local app='' dir
  if [ -n "${CUTALONG_DIR:-}" ]; then
    app="$CUTALONG_DIR/Cutalong.app"
  else
    for dir in /Applications "$HOME/Applications"; do
      [ -z "$app" ] && [ -d "$dir/Cutalong.app" ] && app="$dir/Cutalong.app"
    done
    if [ -z "$app" ]; then
      [ -w /Applications ] && app='/Applications/Cutalong.app' || app="$HOME/Applications/Cutalong.app"
    fi
  fi

  if [ -f "$app/$COMMAND" ]; then
    say "Cutalong is already in $(dirname "$app")"
  else
    ! running "$app" || stop 'Cutalong is open, and too old for Claude Code to use. Quit it and run this again.'
    download "$app"
  fi

  local skill="$HOME/.claude/skills/cutalong" claude=''
  [ -d "$HOME/.claude" ] || command -v claude >/dev/null 2>&1 || claude='Claude Code isn’t on this Mac yet. The skill is ready for when it is: https://claude.com/claude-code'

  if [ -f "$skill/SKILL.md" ] && [ ! -f "$skill/.cutalong.json" ]; then
    stop "There is already a skill called cutalong in $skill that Cutalong didn’t write. Move it away and run this again."
  fi
  if [ ! -f "$skill/SKILL.md" ]; then
    ! running "$app" ||
      stop 'Cutalong is open, and adds its skill as it opens. Quit it and run this again, or press Install beside Claude Code in its Settings, under This Mac.'
    mkdir -p "$skill"
    printf '{"version":"install","exe":"","cli":"","home":""}\n' >"$skill/.cutalong.json"
  fi

  say 'Opening Cutalong'
  # Set by an app built as Cutalong is, and handed on by open, this would run it as plain Node, with no window.
  env -u ELECTRON_RUN_AS_NODE open "$app" || stop "Cutalong is installed but didn’t open. Open it from $(dirname "$app"), and it adds its skill to Claude Code."
  local waited=0
  # Cutalong writes its mark last, so one that isn't this script's says the whole skill is there.
  while [ ! -f "$skill/SKILL.md" ] || grep -q '"version":"install"' "$skill/.cutalong.json" 2>/dev/null; do
    [ "$waited" -lt 60 ] || stop 'Cutalong is installed, but hasn’t added its skill to Claude Code yet. Press Install beside Claude Code in its Settings, under This Mac.'
    sleep 1
    waited=$((waited + 1))
  done

  say ''
  if [ -n "$claude" ]; then
    say "$claude"
  else
    say 'Claude Code can use Cutalong now. Set Cutalong up and drop in a video. Once it has a first cut, start a new Claude Code session and ask for an edit:'
    say '  “Tighten the intro of my newest video in Cutalong.”'
  fi
}

# Called on the last line, so a script cut off on its way here does nothing.
main
