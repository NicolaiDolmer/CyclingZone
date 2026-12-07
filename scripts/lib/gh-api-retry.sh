#!/bin/bash
# gh-api-retry.sh — `gh api` til en fil, med retry KUN ved forbigaaende fejl (#9278).
#
# Hvorfor: frontend-smoke henter e2e-shard-metrics-artefakter med
# `gh api .../artifacts/$id/zip`. GitHubs API svarer af og til HTTP 502/503
# (set 4x paa #9273 den 7/12, hver gang paa et andet artefakt), og uden retry
# gjorde et enkelt 5xx hele checket roedt, selv om alle shards bestod.
#
# Forskel fra gh-retry.sh: den proever igen ved ALLE fejl med fast pause og
# skriver direkte til stdout. Her:
#   - retry kun ved 5xx og netvaerksfejl (ingen HTTP-kode i fejlteksten);
#     4xx (forkert id, udloebet artefakt, manglende rettighed) fejler straks,
#     for det bliver ikke bedre af at vente.
#   - backoff: 5/15/30/60 s (4 genforsoeg, 5 forsoeg i alt).
#   - output skrives atomisk: tmp-fil -> mv, saa et halvt download aldrig
#     ender som en (korrupt) zip.
#
# Brug:
#   source scripts/lib/gh-api-retry.sh
#   gh_api_to_file "artifact-$id.zip" "repos/$REPO/actions/artifacts/$id/zip"
#   gh_api_to_file artifacts.jsonl --paginate "repos/$REPO/actions/runs/$RUN_ID/artifacts" --jq '.artifacts[]'
#
# Env (til tests):
#   GH_API_RETRY_DELAYS  mellemrums-separerede ventetider (default "5 15 30 60")
#   GH_API_RETRY_GH      gh-binaeren (default "gh")
#   GH_API_RETRY_SLEEP   sleep-kommandoen (default "sleep")
#
# Exit-kode: 0 ved succes, ellers gh's sidste exit-kode. Fejltekst fra gh
# sendes videre til stderr.

gh_api_to_file() {
  local out="$1"
  shift
  local gh_bin="${GH_API_RETRY_GH:-gh}"
  local sleep_bin="${GH_API_RETRY_SLEEP:-sleep}"
  local delays
  read -r -a delays <<< "${GH_API_RETRY_DELAYS:-5 15 30 60}"
  local attempts=$(( ${#delays[@]} + 1 ))

  local tmp="${out}.part"
  local err
  err="$(mktemp)"
  local i rc code
  for ((i = 1; i <= attempts; i++)); do
    rc=0
    "$gh_bin" api "$@" > "$tmp" 2> "$err" || rc=$?
    if [ "$rc" -eq 0 ]; then
      mv -f "$tmp" "$out"
      rm -f "$err"
      return 0
    fi
    cat "$err" >&2
    code="$(grep -oE 'HTTP [0-9]{3}' "$err" | tail -n 1 | grep -oE '[0-9]{3}' || true)"
    if [ -n "$code" ] && [ "$code" -lt 500 ]; then
      echo "  [gh-api-retry] HTTP $code er ikke forbigaaende, proever ikke igen: gh api $*" >&2
      break
    fi
    if [ "$i" -lt "$attempts" ]; then
      local pause="${delays[$((i - 1))]}"
      echo "  [gh-api-retry] forsoeg $i/$attempts fejlede (${code:+HTTP $code}${code:-netvaerk}, exit $rc), venter ${pause}s" >&2
      "$sleep_bin" "$pause"
    else
      echo "  [gh-api-retry] alle $attempts forsoeg fejlede (sidste exit $rc): gh api $*" >&2
    fi
  done
  rm -f "$tmp" "$err"
  return "$rc"
}
