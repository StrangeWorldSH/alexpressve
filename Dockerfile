FROM oven/bun:1.4.5-alpine AS bun-bin

FROM node:22-alpine

COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun

WORKDIR /app

COPY package.json bun.lock ./
RUN test -f bun.lock && bun install --frozen-lockfile

COPY . .

RUN bun run build

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["npm", "start"]
