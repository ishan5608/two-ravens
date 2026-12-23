#!/usr/bin/env bash
# Asks for the Gemini API key without showing it, and saves it to .env only if Google accepts it.
set -euo pipefail
env_file="$(cd "$(dirname "$0")/.." && pwd)/.env"
read -rsp 'Paste the API key, then press Enter: ' key || true
echo
key="$(printf '%s' "$key" | tr -d '[:space:]')"
if [[ -z "$key" ]]; then echo 'Nothing was pasted. Not saved.'; exit 1; fi
if [[ "$key" == gen-lang-client-* ]]; then echo 'That is the project ID, not the API key. Not saved.'; exit 1; fi
# The key goes in through stdin, so it never shows up in the process list.
status="$(printf 'x-goog-api-key: %s' "$key" | curl -s -m 20 -o /dev/null -w '%{http_code}' -H @- 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1' || true)"
if [[ "$status" != 200 ]]; then echo "Google did not accept this key (HTTP $status). Not saved."; exit 1; fi
umask 077
touch "$env_file"
rest="$(grep -v '^GEMINI_API_KEY=' "$env_file" || true)"
printf '%s\nGEMINI_API_KEY=%s\n' "$rest" "$key" | sed '/^$/d' > "$env_file"
echo 'The key works and is saved.'
