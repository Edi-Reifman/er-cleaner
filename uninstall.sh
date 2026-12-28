#!/bin/bash
# Удаляет ER Cleaner, его настройки и разрешения. Ваши файлы не трогает.
set -uo pipefail
ID="space.erdesign.cleaner"
read -r -p "Удалить ER Cleaner и его настройки? Напишите да: " A
[ "$A" = "да" ] || { echo "Ничего не удалено."; exit 0; }
pkill -x ERCleaner 2>/dev/null
sleep 1
tccutil reset All "$ID" >/dev/null 2>&1
defaults delete "$ID" >/dev/null 2>&1
rm -rf "/Applications/ER Cleaner.app" "$HOME/Applications/ER Cleaner.app"
rm -rf "$HOME/Library/Caches/$ID" "$HOME/Library/WebKit/$ID" "$HOME/Library/HTTPStorages/$ID" "$HOME/Library/Saved Application State/$ID.savedState"
echo "Готово. Сертификат «ER Cleaner Dev» остался в «Связке ключей», при желании удалите его там."
