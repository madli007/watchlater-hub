#!/usr/bin/env bash
# Keeps the newest N daily and M monthly backups. Usage: prune.sh <backups-dir> <daily> <monthly>
set -euo pipefail
root="${1:-backups}"
keep_daily="${2:-30}"
keep_monthly="${3:-12}"

prune() {
  local dir="$1" keep="$2"
  [ -d "$dir" ] || return 0
  # Folder names are ISO dates (YYYY-MM-DD / YYYY-MM), so lexical order = chronological order.
  ls -1 "$dir" | sort -r | tail -n +"$((keep + 1))" | while read -r old; do
    echo "Brišem $dir/$old"
    rm -rf "${dir:?}/$old"
  done
}

prune "$root/daily" "$keep_daily"
prune "$root/monthly" "$keep_monthly"
