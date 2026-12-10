#!/usr/bin/env bash
#
# Обновление «ОкнаПрофи» на сервере: забрать код, прогнать тесты, перезапустить.
#
#   sudo -u oknaprofi /opt/oknaprofi/deploy/update.sh
#
# Чтобы перезапуск не спрашивал пароль, добавьте в sudoers:
#   oknaprofi ALL=(root) NOPASSWD: /bin/systemctl restart oknaprofi
#
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/oknaprofi}"
SERVICE="${SERVICE:-oknaprofi}"
PORT="${PORT:-3000}"
KEEP_BACKUPS="${KEEP_BACKUPS:-10}"

cd "$APP_DIR"

if ! command -v node > /dev/null 2>&1; then
  echo "Не найден node. Установите Node.js 24 и повторите." >&2
  exit 1
fi

echo "[1/4] Забираю код из GitHub…"
git pull --ff-only

echo "[2/4] Прогоняю тесты…"
# Тесты идут ДО перезапуска: если что-то сломалось, работающая версия
# останется на месте, а не заменится сломанной.
if ! node --test --test-concurrency=1 "test/*.test.js" > /tmp/oknaprofi-tests.log 2>&1; then
  echo "  ТЕСТЫ УПАЛИ — перезапуск отменён."
  echo "  Подробности: /tmp/oknaprofi-tests.log"
  tail -n 20 /tmp/oknaprofi-tests.log
  exit 1
fi
echo "  тесты прошли"

echo "[3/4] Делаю резервную копию базы…"
if [ -f data/oknaprofi.db ]; then
  mkdir -p backups
  STAMP="$(date +%F-%H%M%S)"

  # Скрипт копирования — отдельным файлом, а не через node -e: так не надо
  # экранировать кавычки внутри кавычек, и легче читать.
  cat > /tmp/oknaprofi-backup.js <<'JS'
const { DatabaseSync } = require('node:sqlite');
const stamp = process.argv[2];
const src = new DatabaseSync('data/oknaprofi.db', { readOnly: true });
// VACUUM INTO даёт согласованную копию, даже если приложение сейчас пишет.
src.exec(`VACUUM INTO 'backups/oknaprofi-${stamp}.db'`);
src.close();
JS

  if node /tmp/oknaprofi-backup.js "$STAMP"; then
    echo "  копия: backups/oknaprofi-${STAMP}.db"
  else
    echo "  ВНИМАНИЕ: копию сделать не удалось (продолжаю, база не менялась)"
  fi
  rm -f /tmp/oknaprofi-backup.js

  # Оставляем только последние KEEP_BACKUPS копий.
  if [ "$(ls -1 backups/oknaprofi-*.db 2>/dev/null | wc -l)" -gt "$KEEP_BACKUPS" ]; then
    ls -1t backups/oknaprofi-*.db | tail -n "+$((KEEP_BACKUPS + 1))" | while read -r old; do
      rm -f -- "$old"
    done
    echo "  старые копии удалены, оставлено $KEEP_BACKUPS"
  fi
else
  echo "  базы ещё нет — пропускаю"
fi

echo "[4/4] Перезапускаю сервис…"
sudo systemctl restart "$SERVICE"

# Ждём, пока приложение поднимется: миграции на большой базе могут занять
# несколько секунд, поэтому не проверяем сразу после restart.
TRIES=20
while [ "$TRIES" -gt 0 ]; do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" > /dev/null 2>&1; then
    echo "Готово. Сервис отвечает на /api/health."
    exit 0
  fi
  TRIES=$((TRIES - 1))
  sleep 1
done

echo "Сервис не поднялся за 20 секунд. Последние строки журнала:"
journalctl -u "$SERVICE" -n 30 --no-pager
exit 1
