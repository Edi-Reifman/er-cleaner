#!/bin/bash
# Проверка ядра удаления на временной папке.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
cc -g -Wall -fsanitize=address,undefined tests/test_core.c src/core.c -o "$OUT/test_core"
"$OUT/test_core"
