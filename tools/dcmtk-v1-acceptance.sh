#!/usr/bin/env bash
# Run the complete DCMTK interoperability gate and retain each command result.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
output_dir="${repo_root}/temp/dcmtk-v1.0/${timestamp}"
mkdir -p "$output_dir"

if [[ -z "${PACS_TEST_DATABASE_URL:-}" && -f "$repo_root/.env" ]]; then
  set -a
  # .env is local operator configuration and is ignored by git.
  source "$repo_root/.env"
  set +a
fi
: "${PACS_TEST_DATABASE_URL:?PACS_TEST_DATABASE_URL must point to an isolated test database}"

for program in echoscu findscu storescu storescp movescu getscu curl; do
  command -v "$program" >/dev/null || {
    printf 'missing required DCMTK/tool: %s\n' "$program" >&2
    exit 1
  }
done

tests=(
  dimse_interop
  find_interop
  retrieve_interop
  router_dimse_interop
  qido_interop
  wado_interop
  byte_fidelity
  startup
)

summary="$output_dir/summary.tsv"
printf 'test\texit_code\tlog\n' >"$summary"
failed=0
for test_name in "${tests[@]}"; do
  log_file="$output_dir/${test_name}.log"
  printf '==> cargo test -p pacsd --test %s\n' "$test_name" | tee "$log_file"
  set +e
  (
    cd "$repo_root"
    CI=1 PACS_TEST_DATABASE_URL="$PACS_TEST_DATABASE_URL" \
      cargo test -p pacsd --test "$test_name" -- --nocapture
  ) >>"$log_file" 2>&1
  code=$?
  set -e
  printf '%s\t%s\t%s\n' "$test_name" "$code" "${log_file#$repo_root/}" >>"$summary"
  if [[ "$code" -ne 0 ]]; then
    failed=1
    printf 'FAILED %s (see %s)\n' "$test_name" "$log_file" >&2
  else
    printf 'PASSED %s\n' "$test_name"
  fi
done

printf 'Acceptance output: %s\n' "$output_dir"
cat "$summary"
if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
