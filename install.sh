#!/bin/bash
# Собирает ER Cleaner на этом Mac и кладёт в «Программы».
set -e
cd "$(dirname "$0")"
fail() { echo; echo "Ошибка: $1"; exit 1; }
[ "$(uname)" = "Darwin" ] || fail "установщик работает только на macOS."
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 11 ] || fail "нужна macOS 11 или новее."
if ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install || true
  echo "Нужны бесплатные инструменты Apple. Нажмите «Установить» в открывшемся окне,"
  echo "дождитесь окончания и запустите этот файл ещё раз."
  exit 0
fi
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
APP="$WORK/ER Cleaner.app"
VERSION="$(sed -n 's:.*CFBundleShortVersionString</key><string>\([^<]*\)<.*:\1:p' src/Info.plist)"
echo "Собираю ER Cleaner ${VERSION}…"
bash scripts/build.sh "$WORK" >"$WORK/log.txt" 2>&1 || { cat "$WORK/log.txt"; fail "сборка не прошла. Текст выше поможет понять причину."; }
# Постоянный сертификат сохраняет выданный доступ к диску после обновлений.
CERT="ER Cleaner Dev"
# Сертификатов с этим именем может быть несколько, поэтому подписываем по отпечатку, а не по имени.
KEYS="$(security find-identity -p codesigning 2>/dev/null | grep -F "\"${CERT}\"" | grep -oE '[0-9A-F]{40}' | awk '!seen[$0]++' || true)"
# Первым берём тот, которым подписана установленная программа: тогда доступ к диску сохранится.
for OLD in "/Applications/ER Cleaner.app" "$HOME/Applications/ER Cleaner.app"; do
  [ -d "$OLD" ] || continue
  USED="$(codesign -d -r- "$OLD" 2>&1 | grep -oE 'H"[0-9a-fA-F]{40}"' | head -1 | tr -d 'H"' | tr 'a-f' 'A-F' || true)"
  if [ -n "$USED" ] && echo "$KEYS" | grep -q "$USED"; then KEYS="$USED $(echo "$KEYS" | grep -v "$USED" || true)"; break; fi
done
SIGNED=""
for KEY in $KEYS; do
  if codesign --force --sign "$KEY" "$APP" 2>"$WORK/sign.txt"; then SIGNED="$KEY"; break; fi
done
if [ -n "$SIGNED" ]; then
  echo "Подписано сертификатом «${CERT}» (${SIGNED:0:8})."
elif [ -n "$KEYS" ]; then
  cat "$WORK/sign.txt"; fail "не удалось подписать программу сертификатом «${CERT}»."
else
  codesign --force --sign - "$APP" 2>/dev/null || fail "не удалось подписать программу."
  echo "Сертификат «${CERT}» не найден, подпись временная: доступ к диску придётся выдать заново."
  echo "Чтобы этого избежать: bash scripts/make-cert.sh, затем снова bash install.sh"
fi
DEST="/Applications"
[ -w "$DEST" ] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
# Старая версия живёт в строке меню даже без окна: пока она не завершена, откроется именно она.
if pgrep -x ERCleaner >/dev/null; then
  echo "Закрываю старую версию…"
  pkill -x ERCleaner || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -x ERCleaner >/dev/null || break; sleep 0.5; done
  if pgrep -x ERCleaner >/dev/null; then pkill -9 -x ERCleaner || true; sleep 1; fi
  if pgrep -x ERCleaner >/dev/null; then fail "старая версия не закрылась. Завершите ER Cleaner через значок в строке меню и повторите."; fi
fi
rm -rf "$DEST/ER Cleaner.app"
cp -R "$APP" "$DEST/"
echo "Готово, установлена версия $VERSION: $DEST/ER Cleaner.app"
open "$DEST/ER Cleaner.app"
