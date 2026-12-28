#!/usr/bin/env bash
# Mines every project in repos.txt, several at a time. Usage: mine.sh <corpus folder> <seconds per project> [script] [project ...]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; corpus="$(cd "$1" && pwd)"; seconds="$2"; script="${3:-mine}"; shift $(( $# < 3 ? $# : 3 ))
mkdir -p "$corpus/repos" "$corpus/$script"
docker build -q -t two-ravens-miner "$here" >/dev/null
if [[ $# -gt 0 ]]; then printf '%s\n' "$@"; else grep -v '^#' "$here/repos.txt"; fi |
xargs -P "${JOBS:-9}" -I{} bash -c '
  project="$1"; name="${project##*/}"; corpus="$2"; here="$3"; script="$5"
  [[ -d "$corpus/repos/$name.git" ]] || git clone -q --bare "https://github.com/$project.git" "$corpus/repos/$name.git"
  docker run --rm --name "two-ravens-mine-$name" --network none --cap-drop ALL --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
    --memory 1g --cpus 1 --pids-limit 256 -v "$corpus/repos/$name.git:/repo/$name.git:ro" -v "$here:/miner:ro" -v "$corpus/$script:/out" \
    two-ravens-miner python "/miner/$script.py" "/repo/$name.git" "/out/$name.json" "$4" 2>"$corpus/$script/$name.log" || echo "$name: failed, see $corpus/$script/$name.log"
' _ {} "$corpus" "$here" "$seconds" "$script"
