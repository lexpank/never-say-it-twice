#!/bin/sh
# never-say-it-twice launcher: finds node >= 20 and runs the plugin.
#   run.sh hook <event>   a hook (reads the hook JSON on stdin); always exits 0, so it never breaks a session
#   run.sh mcp            the MCP server (stdio)
# Hooks often run without your shell's PATH (nvm, volta and fnm add node only in interactive shells),
# so this looks in the usual install places too. With no node found, a hook exits 0 quietly; the MCP
# server reports the problem on stderr.
# No forks on the way to node: a hook is a process per tool call, and every fork is milliseconds.
case "$0" in */*) here="${0%/*}" ;; *) here=. ;; esac
entry="$here/../dist/nsit.mjs"

# Where to remember which node was found. Without the plugin data folder, a private per-user folder.
if [ -n "${CLAUDE_PLUGIN_DATA:-}" ]; then
  data="$CLAUDE_PLUGIN_DATA"
else
  data="${TMPDIR:-/tmp}/nsit-$(id -u)"
fi
[ -d "$data" ] || { mkdir -p "$data" 2>/dev/null && chmod 700 "$data" 2>/dev/null; }
[ -d "$data" ] && [ -O "$data" ] || data=""   # not ours: don't trust or write a cache there
cache="${data:+$data/node-path}"
# Node 22.1+ reuses compiled code of the bundle between runs (older Node ignores this).
[ -n "$data" ] && export NODE_COMPILE_CACHE="$data/compile-cache"

ok_node() { # ok_node <path>: executable and major version >= 20
  [ -x "$1" ] || return 1
  "$1" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null
}

find_node() {
  if [ -n "${NSIT_NODE:-}" ] && ok_node "$NSIT_NODE"; then echo "$NSIT_NODE"; return 0; fi
  # The cached path is trusted only while the binary is unchanged since it was checked.
  if [ -n "$cache" ] && [ -r "$cache" ]; then
    read -r c < "$cache"
    if [ -x "$c" ] && ! [ "$c" -nt "$cache" ]; then echo "$c"; return 0; fi
  fi
  for c in \
    "$(command -v node 2>/dev/null)" \
    $(ls -d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -r) \
    "$HOME/.volta/bin/node" \
    "$HOME/.local/share/fnm/aliases/default/bin/node" \
    "$HOME/.fnm/aliases/default/bin/node" \
    "$HOME/.asdf/shims/node" \
    "$HOME/.local/share/mise/shims/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    /usr/bin/node; do
    if [ -n "$c" ] && ok_node "$c"; then
      [ -n "$cache" ] && printf '%s\n' "$c" > "$cache" 2>/dev/null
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
  [ -n "$data" ] && echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) no node >= 20 found; hook '$*' skipped" >> "$data/launcher.log" 2>/dev/null
  exit 0
fi

if [ "${1:-}" = "mcp" ]; then
  exec "$node_bin" "$entry" "$@"
fi
# Hooks: whatever node does, the session must not break. If it failed to run at all, forget the cache.
"$node_bin" "$entry" "$@"
status=$?
if [ "$status" -ge 126 ] && [ -n "$cache" ]; then rm -f "$cache" 2>/dev/null; fi
exit 0
