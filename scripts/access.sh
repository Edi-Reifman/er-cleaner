#!/bin/bash
# Разрешения ER Cleaner. Включить доступ за вас команда не может: macOS требует сделать это руками.
#   bash scripts/access.sh          сбросить доступ к диску и открыть нужный раздел настроек
#   bash scripts/access.sh all      открыть по очереди все разделы с разрешениями
#   bash scripts/access.sh reset    сбросить все разрешения ER Cleaner
#   bash scripts/access.sh check    показать, чем подписана программа
set -uo pipefail
ID="space.erdesign.cleaner"
APP="/Applications/ER Cleaner.app"
[ -d "$APP" ] || APP="$HOME/Applications/ER Cleaner.app"
[ -d "$APP" ] || { echo "ER Cleaner не установлен. Сначала: bash install.sh"; exit 1; }
PANE="x-apple.systempreferences:com.apple.preference.security?Privacy_"
quit_app() { pkill -x ERCleaner 2>/dev/null; return 0; }
step() { echo; echo "$1"; open "$2"; read -r -p "Готово? Нажмите Enter… " _; }
case "${1:-disk}" in
  disk)
    quit_app
    tccutil reset SystemPolicyAllFiles "$ID"
    open "${PANE}AllFiles"
    open -R "$APP"
    echo "1. Если ER Cleaner есть в списке, выделите его и нажмите «−»."
    echo "2. Перетащите ER Cleaner из окна Finder в список «Полный доступ к диску»."
    echo "3. Включите переключатель и подтвердите паролем."
    read -r -p "Когда закончите, нажмите Enter: программа откроется заново… " _
    open "$APP" ;;
  all)
    quit_app
    open -R "$APP"
    step "Полный доступ к диску: перетащите ER Cleaner в список и включите." "${PANE}AllFiles"
    step "Управление приложениями: включите ER Cleaner, если он есть в списке." "${PANE}AppBundles"
    step "Автоматизация: включите Finder и System Events под ER Cleaner. Пункт появится после первого запроса." "${PANE}Automation"
    step "Уведомления: разрешите для ER Cleaner, если нужны предупреждения." "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
    open "$APP" ;;
  reset)
    quit_app
    tccutil reset All "$ID"
    echo "Все разрешения сброшены. macOS спросит их снова, полный доступ к диску: bash scripts/access.sh" ;;
  check)
    codesign -d -r- -vv "$APP" ;;
  *)
    sed -n '3,6p' "$0"; exit 1 ;;
esac
