# ОкнаПрофи — образ приложения.
#
# Зависимостей у проекта нет, поэтому установка пакетов не нужна: копируем
# исходники и запускаем. База SQLite создаётся при первом старте и живёт в
# /app/data — этот каталог надо выносить в постоянный том, иначе заказы
# пропадут при пересборке контейнера.
#
# Node 24, а не 22: встроенный модуль node:sqlite появился в 22.5 только под
# флагом --experimental-sqlite, а с 24 работает без него.
FROM node:24-alpine

# tini — корректная обработка SIGTERM: без него node в PID 1 не получает
# сигнал остановки, и контейнер убивается по таймауту вместо мягкой остановки.
RUN apk add --no-cache tini

WORKDIR /app

# Сначала только манифест: слой кэшируется, пока не менялись зависимости.
COPY package.json ./

# Исходники. data/ намеренно не копируем — она в .dockerignore.
COPY bin ./bin
COPY src ./src
COPY public ./public
COPY seed ./seed

# Каталог базы. Права — пользователю node (он есть в официальном образе).
RUN mkdir -p /app/data && chown -R node:node /app/data

USER node

ENV NODE_ENV=production \
    PORT=3000 \
    DB=/app/data/oknaprofi.db

EXPOSE 3000

# Проверка живости: orchestrator перезапустит контейнер, если API не отвечает.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "bin/serve.mjs", "--seed"]
