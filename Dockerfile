FROM node:22-alpine
RUN apk add --no-cache openssl libc6-compat
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY packages ./packages
COPY services ./services
COPY simulators ./simulators
COPY scenario-runner ./scenario-runner
COPY load-test ./load-test
COPY docker/entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh
ENV DATABASE_URL=postgresql://pariksha:pariksha@localhost:5432/payments
RUN npx prisma generate --schema services/payments/prisma/schema.prisma \
  && npx prisma generate --schema services/allocation/prisma/schema.prisma \
  && npx prisma generate --schema services/scoring/prisma/schema.prisma \
  && npx prisma generate --schema services/notifications/prisma/schema.prisma
ENTRYPOINT ["/entrypoint.sh"]
