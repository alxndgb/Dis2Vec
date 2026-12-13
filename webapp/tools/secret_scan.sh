#!/usr/bin/env bash
# Block commits that carry credentials. Shell only (no Python), so it can run as a git pre-commit hook anywhere.
#
#   tools/secret_scan.sh --staged      scan the staged content of every staged file (pre-commit hook)
#   tools/secret_scan.sh <path>...     scan files or directories on disk
#
# Checks:
#   1. credential patterns: Anthropic keys, AWS access keys, Bedrock API keys, private keys, and assignments of a
#      non-empty value to a credential variable (ANTHROPIC_API_KEY=..., AWS_SECRET_ACCESS_KEY=..., ...);
#   2. the literal values of credentials present in this machine's environment and in ~/.claude/settings.json
#      (compared in memory; never printed);
#   3. for files under webapp/: internal host, path and user names that must not be published.
# Only file names and the rule that matched are printed, never the matching text.
set -uo pipefail

ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
chmod 700 "$tmp"

CRED_VARS='ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_ACCESS_KEY_ID|AWS_BEARER_TOKEN_BEDROCK|DISATLAS_ACCESS_KEY|CLAUDE_CODE_OAUTH_TOKEN'
PATTERNS=(
  'anthropic-key|sk-ant-[A-Za-z0-9_-]{20,}'
  'aws-access-key|(AKIA|ASIA)[A-Z0-9]{16}'
  'bedrock-api-key|ABSK[A-Za-z0-9+/=]{20,}'
  'private-key|-----BEGIN [A-Z ]*PRIVATE KEY-----'
  "credential-assignment|(${CRED_VARS})[\"']?[[:space:]]*[:=][[:space:]]*[\"']?[A-Za-z0-9+/_.=-]{12,}"
)
INTERNAL='astrazeneca|azcollaboration|kwfh644|CyrusBabak|usplscp[a-z0-9]*|/oscache/|/projects/rd/|/scratch/kwfh|azu-alexion|Posit Connect|Bedrock gateway'

# --- 2. literal values of live credentials (kept in a private temp file, never echoed)
vals="$tmp/vals"; : > "$vals"
for v in ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_ACCESS_KEY_ID AWS_BEARER_TOKEN_BEDROCK DISATLAS_ACCESS_KEY CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_BEDROCK_BASE_URL; do
  x="${!v:-}"; [ ${#x} -ge 8 ] && printf '%s\n' "$x" >> "$vals"
done
for f in "$HOME/.claude/settings.json" "$ROOT/webapp/run/env.local" "$ROOT/webapp/.env"; do
  [ -f "$f" ] || continue
  grep -Eo "\"?(${CRED_VARS}|ANTHROPIC_BEDROCK_BASE_URL)\"?[[:space:]]*[:=][[:space:]]*\"[^\"]{8,}\"|(${CRED_VARS}|ANTHROPIC_BEDROCK_BASE_URL)=[^[:space:]\"']{8,}" "$f" 2>/dev/null \
    | sed -E 's/^[^:=]*[:=][[:space:]]*"?//; s/"$//' >> "$vals"
done
sort -u -o "$vals" "$vals"
[ -n "${SECRET_SCAN_DEBUG:-}" ] && echo "secret_scan: $(wc -l < "$vals") live credential values loaded (not shown)" >&2

# --- collect the content to scan into $tmp/files/<path>
mkdir -p "$tmp/files"
if [ "${1:-}" = "--staged" ]; then
  git -C "$ROOT" diff --cached --name-only --diff-filter=ACMR -z | while IFS= read -r -d '' p; do
    mkdir -p "$tmp/files/$(dirname "$p")"
    git -C "$ROOT" show ":$p" > "$tmp/files/$p" 2>/dev/null
  done
else
  for a in "$@"; do
    find "$a" -type f -not -path '*/.git/*' -not -path '*/__pycache__/*' -print0 | while IFS= read -r -d '' p; do
      rel=$(realpath --relative-to="$ROOT" "$p"); mkdir -p "$tmp/files/$(dirname "$rel")"; cp "$p" "$tmp/files/$rel"
    done
  done
fi

fail=0
cd "$tmp/files" || exit 0
while IFS= read -r -d '' f; do
  f=${f#./}
  case "$f" in webapp/tools/secret_scan.sh) continue;; esac          # this file holds the patterns themselves
  for pr in "${PATTERNS[@]}"; do
    name=${pr%%|*}; re=${pr#*|}
    if grep -Eq -- "$re" "$f"; then echo "secret_scan: $f: $name"; fail=1; fi
  done
  if [ -s "$vals" ] && grep -Fq -f "$vals" "$f"; then echo "secret_scan: $f: value of a live credential"; fail=1; fi
  case "$f" in
    webapp/*) if grep -Eiq -- "$INTERNAL" "$f"; then echo "secret_scan: $f: internal name ($(grep -Eio -- "$INTERNAL" "$f" | sort -u | tr '\n' ' '))"; fail=1; fi;;
  esac
done < <(find . -type f -print0)

if [ $fail -ne 0 ]; then
  echo "secret_scan: blocked. Remove the flagged content (or unstage the file) and try again." >&2
  exit 1
fi
exit 0
