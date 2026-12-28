#!/bin/bash
# Архив для скачивания из последнего коммита: build/ER-Cleaner.zip
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
git archive --format=zip --prefix=ER-Cleaner/ -o build/ER-Cleaner.zip HEAD
echo "Готово: build/ER-Cleaner.zip"
