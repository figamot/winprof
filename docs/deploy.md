# Деплой

Приложение — это Node-сервер с базой SQLite. Ему нужен процесс и файловое
хранилище, поэтому **GitHub Pages не подойдёт**: он раздаёт только статику, а
здесь вся работа идёт на сервере (авторизация, расчёт, заказы, PDF).

В репозитории лежит всё, что нужно для деплоя:

| Файл | Зачем |
|---|---|
| `Dockerfile` | образ приложения (Node 24 Alpine, без зависимостей) |
| `.dockerignore` | не тащит в образ `data/`, тесты и документацию |
| `render.yaml` | Blueprint для Render: сервис + постоянный диск |
| `.github/workflows/ci.yml` | тесты на каждый push и pull request |
| `deploy/oknaprofi.service` | systemd-юнит: автозапуск, изоляция, перезапуск |
| `deploy/nginx-oknaprofi.conf` | nginx: HTTPS и проксирование на 127.0.0.1:3000 |
| `deploy/Caddyfile` | Caddy: HTTPS и проксирование на app:3000 (вариант с Compose) |
| `deploy/docker-compose.yml` | Compose: приложение + Caddy, постоянные тома |
| `deploy/oknaprofi.env.example` | шаблон файла с паролем администратора |
| `deploy/update.sh` | обновление: pull, тесты, бэкап базы, перезапуск |

## Вариант 1. Свой сервер (VPS) — выбран для боевого запуска

Ниже — полная последовательность для чистого Ubuntu 22.04/24.04. Всё, что
разложено по серверу, лежит в `deploy/`.

### Что нужно

- VPS с Ubuntu и root-доступом, 1 ГБ RAM хватает;
- домен, направленный A-записью на IP сервера (для HTTPS);
- Node.js **24** — в 22.5 встроенный `node:sqlite` работает только с флагом
  `--experimental-sqlite`, поэтому 24 предпочтительнее.

### 1. Пользователь и Node.js

Приложение не должно работать под root: у него есть доступ к базе заказов.

```bash
# Отдельный пользователь без права входа в систему
sudo useradd --system --create-home --shell /usr/sbin/nologin oknaprofi

# Node.js 24 из nodesource
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs git

node --version   # должно быть v24.x
which node       # запомните путь, если он не /usr/bin/node
```

### 2. Код и база

```bash
sudo -u oknaprofi git clone https://github.com/figamot/winprof.git /opt/oknaprofi
cd /opt/oknaprofi
sudo -u oknaprofi mkdir -p data backups
```

Каталог `data/` создастся сам при первом запуске, но права должны быть у
пользователя сервиса — поэтому создаём заранее.

### 3. Пароль администратора

```bash
sudo install -m 600 -o root -g root deploy/oknaprofi.env.example /etc/oknaprofi.env
sudo nano /etc/oknaprofi.env     # заменить OKNAPROFI_ADMIN_PASSWORD
```

Пароль действует только при создании администратора на пустой базе. Дальше
он хранится в базе хешем scrypt, и файл можно оставить как есть.

### 4. systemd

```bash
sudo cp deploy/oknaprofi.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now oknaprofi
sudo systemctl status oknaprofi        # должно быть active (running)
journalctl -u oknaprofi -n 30 --no-pager
```

В юните уже учтено:

| Настройка | Зачем |
|---|---|
| `Restart=always` | приложение поднимется после падения |
| `ProtectSystem=strict` + `ReadWritePaths=data` | процесс может писать только в каталог базы |
| `PrivateTmp`, `ProtectHome`, `NoNewPrivileges` | изоляция от остальной системы |
| `KillSignal=SIGTERM`, `TimeoutStopSec=15` | мягкая остановка: сервер закрывает базу |

Проверка, что приложение живо локально:

```bash
curl http://127.0.0.1:3000/api/health
# {"ok":true,"service":"oknaprofi",...}
```

### 5. nginx и HTTPS

Порт 3000 наружу не открываем — снаружи только nginx.

```bash
sudo apt-get install -y nginx certbot python3-certbot-nginx

sudo cp deploy/nginx-oknaprofi.conf /etc/nginx/sites-available/oknaprofi
sudo nano /etc/nginx/sites-available/oknaprofi   # заменить домен
sudo ln -s /etc/nginx/sites-available/oknaprofi /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default

sudo nginx -t && sudo systemctl reload nginx
```

Пока сертификата нет, в конфиге закомментируйте `ssl_certificate`,
`ssl_certificate_key` и блок `listen 443` — иначе `nginx -t` не пройдёт.
Затем выпустите сертификат, он сам допишет SSL-блок:

```bash
sudo certbot --nginx -d ваш-домен.рф
```

В конфиге nginx уже настроено: `client_max_body_size 160m` (сервер принимает
тело до 128 МБ — выгрузка базы с фото весит ~20 МБ, без запаса импорт получит
413), `gzip` для `app.js` и JSON, таймауты 120 с на генерацию PDF и импорт и
заголовки `X-Forwarded-Proto`, чтобы флаг `Secure` у cookie сессии ставился
правильно.

Если сервер за фаерволом:

```bash
sudo ufw allow 22,80,443/tcp
```

### 6. Обновление

```bash
sudo -u oknaprofi /opt/oknaprofi/deploy/update.sh
```

Скрипт делает четыре шага: `git pull`, прогон тестов, резервная копия базы
через `VACUUM INTO` (согласованная копия даже во время записи), перезапуск с
проверкой `/api/health`. Если тесты упали — перезапуск отменяется, рабочая
версия остаётся на месте.

Чтобы не вводить пароль sudo:

```bash
echo 'oknaprofi ALL=(root) NOPASSWD: /bin/systemctl restart oknaprofi' \
  | sudo tee /etc/sudoers.d/oknaprofi
```

### 7. Резервные копии

Копии складываются в `backups/`, хранятся последние 10. Восстановление:

```bash
sudo systemctl stop oknaprofi
sudo -u oknaprofi cp backups/oknaprofi-2026-12-10-120000.db data/oknaprofi.db
sudo systemctl start oknaprofi
```

Для надёжности стоит выносить копии с сервера (rsync, rclone, бэкап у
хостера): диск VPS не защищает от потери машины.

### Если что-то не работает

| Симптом | Причина и что делать |
|---|---|
| `unable to open database file` | нет прав на `data/`: `sudo chown -R oknaprofi:oknaprofi /opt/oknaprofi` |
| `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite` | Node старше 22.5 или 22.x без флага — поставить 24 |
| 502 от nginx | приложение не поднялось: `journalctl -u oknaprofi -n 50` |
| 413 при импорте | в nginx не применён `client_max_body_size`; предел должен быть не меньше серверного (128 МБ) |
| 503/504 при импорте | прокси оборвал долгий запрос по таймауту. С версии 0.10.1 импорт идёт одной транзакцией (один fsync на весь файл) и сжимается в gzip; если прокси всё равно рвёт — поднять `write`/`read`-таймауты до 600 с (в `deploy/Caddyfile` уже так) |
| импорт идёт минутами, хотя база небольшая | диск с базой очень медленный (HDD, сетевой том): раньше каждый заказ коммитился отдельно (~160 fsync). Проверить, что версия ≥ 0.10.1; с ней весь импорт — одна транзакция |
| пароль админа не подходит | пользователь уже создан раньше; смотреть `journalctl` при первом старте |
| `EACCES` при `git pull` | каталог принадлежит root — `chown -R oknaprofi:oknaprofi /opt/oknaprofi` |

## Вариант 2. Любой хостинг с Docker

Образ самодостаточный, собирается одной командой:

```bash
docker build -t oknaprofi .
docker run -d -p 3000:3000 \
  -v oknaprofi-data:/app/data \
  -e OKNAPROFI_ADMIN_PASSWORD='свой-пароль' \
  --name oknaprofi oknaprofi
```

Переменные окружения:

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `PORT` | `3000` | порт, который слушает сервер |
| `DB` | `/app/data/oknaprofi.db` | путь к файлу базы |
| `OKNAPROFI_ADMIN_PASSWORD` | генерируется | пароль администратора при первом старте |

Том обязателен: `-v` монтирует каталог базы, без него данные пропадут вместе
с контейнером.

## Вариант 3. Render

Разворачивается из GitHub без ручной сборки: Render сам соберёт `Dockerfile`.

1. В [Render](https://render.com) → **New** → **Blueprint**.
2. Выбрать репозиторий `figamot/winprof` — Render прочитает `render.yaml`.
3. Подтвердить создание. Через несколько минут сервис будет доступен по
   адресу вида `https://oknaprofi.onrender.com`.

Пароль администратора Render сгенерирует сам (`generateValue`) и покажет в
разделе **Environment**. Логин — `admin`.

**Про тариф.** В `render.yaml` стоит `plan: starter`, потому что приложению
нужен постоянный диск: заказы лежат в SQLite-файле. На бесплатном тарифе диск
не поддерживается, база будет обнуляться при каждой пересборке. Если нужна
только демонстрация без сохранения данных — можно поставить `plan: free` и
убрать блок `disk`.

## Вариант 4. Caddy + Docker Compose

Если nginx не нужен, а хочется готовый HTTPS без certbot — в репозитории есть
пара `deploy/Caddyfile` + `deploy/docker-compose.yml`: Caddy стоит перед
приложением, сам получает сертификат Let's Encrypt, наружу открыты только
80/443.

```bash
# 1. В deploy/Caddyfile заменить домен (окна-пример.рф) и почту в блоке
#    { email ... } на свои. Домен должен A-записью указывать на IP сервера.
# 2. Из корня репозитория:
OKNAPROFI_ADMIN_PASSWORD='свой-пароль' \
  docker compose -f deploy/docker-compose.yml up -d --build
# 3. Логи и пароль (если не задавали):
docker compose -f deploy/docker-compose.yml logs app | head -30
docker compose -f deploy/docker-compose.yml logs caddy
```

**Почему в Caddyfile большие таймауты.** Импорт базы с фото — это запрос на
20 МБ, который пишет 11 МБ картинок в SQLite. На медленном диске (HDD, сетевой
том, домашний сервер) он может идти долго: до версии 0.10.1 импорт 79 заказов
делал ~160 отдельных `COMMIT`, и на одном сервере это заняло 134 секунды.
Caddy рвал запрос на 120 с, браузер показывал 503/504, хотя данные уже
записались. Теперь:

- весь импорт идёт **одной транзакцией** — один fsync на файл, время падает
  до секунд (зависит только от диска);
- тело запроса и ответ сжимаются **gzip** — 20 МБ превращаются в ~10 МБ;
- в `deploy/Caddyfile` таймауты подняты до **600 с** — запас на самый
  медленный диск и канал.

Если у вас свой Caddyfile, перенесите в него блоки `transport http` с
`read_timeout`/`write_timeout`/`response_header_timeout 600s` и `servers {
timeouts { write 600s ... } }` из `deploy/Caddyfile`.

**Данные.** В `deploy/docker-compose.yml` база лежит в томе `data`
(`/app/data`). Том переживает `docker compose down` и пересборку контейнера;
удаляется только `docker compose down -v`. Как бэкапить: скопировать
`oknaprofi.db` из тома (или сделать `VACUUM INTO` внутри контейнера).

**Если данные нужны в каталоге на хосте** — замените у `app` том на
`../data:/app/data` и один раз выдайте права: `sudo chown -R 1000:1000 data`
(пользователь `node` в образе имеет uid 1000; иначе приложение не откроет
базу).

**Один экземпляр.** Как и везде с SQLite, приложение должно быть одно:
не масштабируйте сервис `app` на несколько реплик.

## Что проверить после деплоя

1. `GET /api/health` отвечает `200` с `{"ok":true}` — этот же адрес указан
   как health check у Render.
2. Вход `admin` с паролем из переменной окружения.
3. Конструктор считает изделие и рисует чертёж.
4. После перезапуска сервиса заказы на месте — значит диск подключён верно.

## Ограничения

- **Демо-сид без цен.** `--seed` загружает каталог из `seed/demo-catalog.json`
  (4 профиля, 3 фурнитуры, 4 заполнения). Расчёт работает, но суммы нулевые:
  прайсов в нём нет. Рабочая база с ценами в репозиторий не входит.
- **Один экземпляр.** SQLite рассчитан на один процесс; горизонтально
  масштабировать сервис нельзя.
- **Без HTTPS из коробки.** Render и подобные дают сертификат сам; на своём
  VPS его надо ставить отдельно.
