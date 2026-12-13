#!/usr/bin/env bash
set -euo pipefail

for cmd in pnpm jq; do
  command -v "$cmd" >/dev/null || {
    echo "Error: $cmd is not installed" >&2
    exit 1
  }
done

cd "$(dirname "$0")/.."

packages=()
while IFS= read -r pkg; do
  packages+=("$pkg")
done < <(jq -r '.devDependencies // {} | keys[]' package.json)

if [[ ${#packages[@]} -eq 0 ]]; then
  echo "No devDependencies in package.json"
  exit 0
fi

failed=()
for pkg in "${packages[@]}"; do
  echo "==> $pkg"
  if ! pnpm add --save-dev --save-exact "$pkg@latest"; then
    failed+=("$pkg")
  fi
done

if [[ ${#failed[@]} -gt 0 ]]; then
  echo "Failed to update: ${failed[*]}" >&2
  exit 1
fi
