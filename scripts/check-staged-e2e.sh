#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SPOTIFY_BLOCKER_MODE="${E2E_SPOTIFY_BLOCKER_MODE:-deferred}"
if [[ "$SPOTIFY_BLOCKER_MODE" != "blocked" && "$SPOTIFY_BLOCKER_MODE" != "deferred" ]]; then
  echo "Invalid E2E_SPOTIFY_BLOCKER_MODE=\"$SPOTIFY_BLOCKER_MODE\". Supported values: blocked, deferred."
  exit 1
fi

declare -a STAGE_REPORT_LINES=()

record_stage() {
  local stage_name="$1"
  local status="$2"
  local detail="$3"
  STAGE_REPORT_LINES+=("${stage_name}|${status}|${detail}")
}

print_summary() {
  echo
  echo "Staged E2E summary:"
  for line in "${STAGE_REPORT_LINES[@]}"; do
    IFS='|' read -r stage_name stage_status stage_detail <<<"$line"
    if [[ -n "$stage_detail" ]]; then
      printf ' - %-14s : %-8s %s\n' "$stage_name" "$stage_status" "$stage_detail"
    else
      printf ' - %-14s : %-8s\n' "$stage_name" "$stage_status"
    fi
  done
}

trap print_summary EXIT

run_required_stage() {
  local stage_name="$1"
  shift

  echo "==> Stage [$stage_name]"
  set +e
  "$@"
  local exit_code=$?
  set -e

  if [[ "$exit_code" -eq 0 ]]; then
    record_stage "$stage_name" "passed" ""
    return 0
  fi

  if [[ "$exit_code" -eq 2 ]]; then
    record_stage "$stage_name" "blocked" "dependency/configuration gate reported blocker"
    echo "Stage [$stage_name] blocked."
    exit 2
  fi

  record_stage "$stage_name" "failed" "exit ${exit_code}"
  echo "Stage [$stage_name] failed with exit code ${exit_code}."
  exit "$exit_code"
}

run_spotify_stage() {
  local stage_name="spotify-smoke"
  local smoke_mode="strict"
  if [[ "$SPOTIFY_BLOCKER_MODE" == "deferred" ]]; then
    smoke_mode="noninteractive"
  fi

  echo "==> Stage [$stage_name]"
  set +e
  SPOTIFY_SMOKE_MODE="$smoke_mode" npm run check:spotify-smoke
  local exit_code=$?
  set -e

  if [[ "$exit_code" -eq 0 ]]; then
    if [[ "$smoke_mode" == "strict" ]]; then
      record_stage "$stage_name" "passed" "live auth + playback checks succeeded"
    else
      record_stage "$stage_name" "deferred" "non-interactive validation passed; live auth/device checks deferred"
    fi
    return 0
  fi

  if [[ "$exit_code" -eq 2 ]]; then
    if [[ "$SPOTIFY_BLOCKER_MODE" == "deferred" ]]; then
      record_stage "$stage_name" "deferred" "manual live-auth/device blocker acknowledged"
      echo "Spotify stage deferred due to live-auth/device blocker (mode=deferred)."
      return 0
    fi

    record_stage "$stage_name" "blocked" "manual live-auth/device blocker reported"
    echo "Spotify stage blocked due to live-auth/device requirements (mode=blocked)."
    exit 2
  fi

  record_stage "$stage_name" "failed" "exit ${exit_code}"
  echo "Spotify stage failed with exit code ${exit_code}."
  exit "$exit_code"
}

run_required_stage "foundation" npm run foundation-gate
run_required_stage "realtime-smoke" npm run check:realtime-smoke
run_required_stage "realtime-e2e" npm run check:realtime-e2e-gate
run_required_stage "youtube-smoke" npm run check:youtube-smoke
run_required_stage "article-tts-smoke" npm run check:article-tts-smoke
run_required_stage "curation-smoke" npm run check:curation-smoke
run_required_stage "controls-smoke" npm run check:controls-smoke
run_required_stage "product-flow" npm run check:product-flow-smoke
run_spotify_stage

echo
echo "Staged E2E checklist completed."
