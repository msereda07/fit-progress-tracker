#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf 'Usage: bash obsidian-plugin/install.sh /path/to/vault\n\n'
    printf 'Build and install FIT Tracker into an existing Obsidian vault.\n'
    printf 'Requires Node.js and pnpm. Existing plugin settings are preserved.\n'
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
destination="$vault/.obsidian/plugins/fit-tracker"

(
    cd -- "$plugin_dir"
    pnpm install --frozen-lockfile --prod=false
    pnpm build
)

mkdir -p -- "$destination"
cp -- "$plugin_dir/main.js" "$plugin_dir/manifest.json" "$plugin_dir/styles.css" "$destination/"

printf '\nInstalled FIT Tracker to %s\n' "$destination"
printf 'Restart Obsidian, then enable FIT Tracker in Settings > Community plugins.\n'
printf 'Set Settings > FIT Tracker > CLI binary to the path of fit-progress-tracker.\n'
