#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf 'Usage: bash obsidian-plugin/install.sh /path/to/vault\n\n'
    printf 'Build and install FIT Tracker into an existing Obsidian vault.\n'
    printf 'Builds the plugin and the bundled CLI (fpt-cli.mjs). Requires Node.js 22.19+ and pnpm.\n'
    printf 'Existing plugin settings are preserved.\n'
}

if [[ $# -eq 1 && ( "$1" == "--help" || "$1" == "-h" ) ]]; then
    usage
    exit 0
fi

if [[ $# -ne 1 || -z "$1" ]]; then
    usage >&2
    exit 1
fi

if [[ ! -d "$1/.obsidian" ]]; then
    printf 'Error: %s is not a vault with a .obsidian directory. Open it in Obsidian first.\n' "$1" >&2
    exit 1
fi

for tool in node pnpm; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        printf 'Error: %s is required but was not found on PATH.\n' "$tool" >&2
        exit 1
    fi
done

vault=$(cd -- "$1" && pwd -P)
plugin_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_dir=$(cd -- "$plugin_dir/.." && pwd -P)
destination="$vault/.obsidian/plugins/fit-tracker"

# The bundled CLI comes from the workspace at the repository root.
(
    cd -- "$repo_dir"
    pnpm install --frozen-lockfile
    pnpm --filter fit-progress-tracker build
)

(
    cd -- "$plugin_dir"
    pnpm install --frozen-lockfile --prod=false
    pnpm build
)

mkdir -p -- "$destination"
cp -- "$plugin_dir/main.js" "$plugin_dir/fpt-cli.mjs" "$plugin_dir/manifest.json" "$plugin_dir/styles.css" "$destination/"

printf '\nInstalled FIT Tracker to %s\n' "$destination"
printf 'Restart Obsidian, then enable FIT Tracker in Settings > Community plugins.\n'
printf 'Imports use the bundled CLI (fpt-cli.mjs) and need no further setup.\n'
printf 'To use another CLI, such as the Rust build, set Settings > FIT Tracker > CLI binary.\n'
