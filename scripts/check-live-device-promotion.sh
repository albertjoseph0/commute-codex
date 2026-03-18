#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

declare -a STAGE_REPORT_LINES=()

record_stage() {
  local stage_name="$1"
  local status="$2"
  local detail="$3"
  STAGE_REPORT_LINES+=("${stage_name}|${status}|${detail}")
}

print_summary() {
  echo
  echo "Live device promotion summary:"
  for line in "${STAGE_REPORT_LINES[@]}"; do
    IFS='|' read -r stage_name stage_status stage_detail <<<"$line"
    if [[ -n "$stage_detail" ]]; then
      printf ' - %-16s : %-8s %s\n' "$stage_name" "$stage_status" "$stage_detail"
    else
      printf ' - %-16s : %-8s\n' "$stage_name" "$stage_status"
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

block_macos_stage() {
  local reason="$1"
  record_stage "macos-device" "blocked" "$reason"
  echo "macOS + iPhone/Tesla promotion checks are unavailable on this host."
  echo "Action on macOS:"
  echo "  1) npm run check:live-device-promotion"
  echo "  2) npm run runbook:manual-simulator"
  exit 2
}

run_required_stage "build" npm run build
run_required_stage "backend-health" npm run check:backend-health
run_required_stage "realtime-live" npm run check:realtime-live-relay-smoke
run_required_stage "realtime-e2e" npm run check:realtime-e2e-gate
run_required_stage "product-flow" npm run check:product-flow-smoke

HOST_OS="$(uname -s)"
if [[ "$HOST_OS" != "Darwin" ]]; then
  block_macos_stage "host=${HOST_OS}; macOS required"
fi

if ! command -v xcrun >/dev/null 2>&1; then
  block_macos_stage "xcrun missing (install Xcode + command line tools)"
fi

if ! command -v swift >/dev/null 2>&1; then
  block_macos_stage "swift missing (install Xcode toolchain)"
fi

if ! xcrun --sdk iphonesimulator --show-sdk-path >/dev/null 2>&1; then
  block_macos_stage "iOS simulator SDK/runtime unavailable"
fi

run_required_stage "staged-live" env SIMULATOR_MODE=false npm run check:e2e-staged:strict

if [[ "${LIVE_DEVICE_PROMOTION_CONFIRMED:-false}" != "true" ]]; then
  record_stage "physical-device" "blocked" "manual iPhone/Tesla fallback verification not acknowledged"
  echo "Physical iPhone/Tesla fallback verification is required."
  echo "Run: npm run runbook:manual-simulator"
  echo "Then rerun with LIVE_DEVICE_PROMOTION_CONFIRMED=true."
  exit 2
fi

record_stage "physical-device" "passed" "manual iPhone/Tesla fallback verification acknowledged"
echo
echo "Live device promotion gate passed."
