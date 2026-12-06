#!/bin/sh
# never-say-it-twice launcher: finds node >= 20 and runs the plugin.
#   run.sh hook <event>   a hook (reads the hook JSON on stdin)
#   run.sh mcp            the MCP server (stdio)
# Hooks often run without your shell's PATH (nvm, volta and fnm add node only in interactive shells),
# so this looks in the usual install places too. With no node found, a hook exits 0 quietly so it never
# breaks the session; the MCP server reports the problem on stderr.
here="$(cd "$(dirname "$0")" && pwd)"
entry="$here/../dist/nsit.mjs"
data="${CLAUDE_PLUGIN_DATA:-${TMPDIR:-/tmp}}"
cache="$data/node-path"

ok_node() { # ok_node <path>: executable and major version >= 20
  [ -x "$1" ] || return 1
  "$1" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null
}

find_node() {
  if [ -n "${NSIT_NODE:-}" ] && ok_node "$NSIT_NODE"; then echo "$NSIT_NODE"; return 0; fi
  if [ -r "$cache" ]; then
    c="$(cat "$cache")"
    if [ -x "$c" ]; then echo "$c"; return 0; fi
  fi
  for c in \
    "$(command -v node 2>/dev/null)" \
    $(ls -d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -t v -k 2 -n -r) \
    "$HOME/.volta/bin/node" \
    "$HOME/.local/share/fnm/aliases/default/bin/node" \
    "$HOME/.fnm/aliases/default/bin/node" \
    "$HOME/.asdf/shims/node" \
    "$HOME/.local/share/mise/shims/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    /usr/bin/node; do
    if [ -n "$c" ] && ok_node "$c"; then
      (mkdir -p "$data" && printf '%s\n' "$c" > "$cache") 2>/dev/null
      echo "$c"
      return 0
    fi
  done
  return 1
}

if ! node_bin="$(find_node)"; then
  if [ "${1:-}" = "mcp" ]; then
    echo "never-say-it-twice: needs Node.js 20 or newer, and none was found (looked on PATH and in nvm, volta, fnm, asdf, mise, homebrew). Set NSIT_NODE to a node binary to point at one." >&2
    exit 1
  fi
  (mkdir -p "$data" && echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) no node >= 20 found; hook '$*' skipped" >> "$data/launcher.log") 2>/dev/null
  exit 0
fi

exec "$node_bin" "$entry" "$@"
