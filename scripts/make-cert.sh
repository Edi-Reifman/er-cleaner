#!/bin/bash
# Создаёт в связке ключей «Вход» сертификат для подписи. С ним macOS помнит разрешения после обновлений.
# Сертификат действует только на этом Mac, в интернет ничего не отправляется.
set -euo pipefail
CERT="ER Cleaner Dev"
if security find-identity -p codesigning | grep -qF "\"${CERT}\""; then
  echo "Сертификат «${CERT}» уже есть, новый не нужен."
  exit 0
fi
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
chmod 700 "$WORK"
cat > "$WORK/cert.conf" <<CONF
[req]
distinguished_name = name
x509_extensions = ext
prompt = no
[name]
CN = ${CERT}
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CONF
PASS="$(/usr/bin/openssl rand -hex 16)"
/usr/bin/openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 3650 -config "$WORK/cert.conf" -keyout "$WORK/key.pem" -out "$WORK/cert.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -name "$CERT" -inkey "$WORK/key.pem" -in "$WORK/cert.pem" -out "$WORK/cert.p12" -passout "pass:${PASS}"
security import "$WORK/cert.p12" -k "$HOME/Library/Keychains/login.keychain-db" -P "$PASS" -T /usr/bin/codesign >/dev/null
security find-identity -p codesigning | grep -qF "\"${CERT}\"" || { echo "Не удалось создать сертификат."; exit 1; }
echo "Готово: создан сертификат «${CERT}». Теперь запустите: bash install.sh"
echo "Если macOS спросит доступ к ключу, введите пароль от Mac и нажмите «Разрешать всегда»."
