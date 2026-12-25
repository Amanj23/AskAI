#!/usr/bin/env bash
# Replays the v4 benchmark from its recordings: no API key, no cost, a few minutes.
#
# It runs the measured code, not this checkout: tag benchmark-v4 is commit 0e8f3ae (the one the numbers came from)
# plus the replay change that lets recordings made on one machine play on another (DECISIONS D-60).
# Model replies come from the recordings; validation, policy, execution and every check run live.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
out="$root/bench/replay-out"
work=$(mktemp -d)
cleanup() { cd "$root"; git -C "$root" worktree remove --force "$work/code" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

git -C "$root" rev-parse -q --verify benchmark-v4 >/dev/null || git -C "$root" fetch -q --tags
git -C "$root" worktree add -q "$work/code" benchmark-v4
tar xzf "$root/bench/results/v4/recordings.tgz" -C "$work"
mkdir -p "$out"

cd "$work/code"
echo "Installing the measured code (tag benchmark-v4)..."
pnpm i --frozen-lockfile >/dev/null
export LLM_MODE=replay
unset ANTHROPIC_API_KEY

for spec in "b1 3" "b0plus 1"; do
  set -- $spec
  echo "Replaying $1 ($2 run(s) of each of the 105 test scenarios)..."
  pnpm -s eval test --system "$1" --runs "$2" --cassettes "$work/runs-v5" > "$out/$1.log" 2>&1 || true
  grep -m1 "scenario runs passed" "$out/$1.log" || { echo "replay failed, see $out/$1.log"; exit 1; }
  cp "$(ls -t packages/eval/reports/test-"$1"-*.md | head -1)" "$out/$1-report.md"
done
echo "Recorded: b1 286/315, b0plus 80/105. Full replay reports: $out/"
