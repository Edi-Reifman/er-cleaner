#!/bin/bash
# Архив для скачивания из последнего коммита: ER-Cleaner.zip
set -euo pipefail
cd "$(dirname "$0")/.."
git archive --format=zip --prefix=ER-Cleaner/ -o ER-Cleaner.zip HEAD
echo "Готово: ER-Cleaner.zip"
