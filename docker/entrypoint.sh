#!/bin/sh
set -eu
if [ -n "${PRISMA_SCHEMA:-}" ]; then
  i=0
  until npx prisma migrate deploy --schema "$PRISMA_SCHEMA"; do
    i=$((i + 1))
    if [ "$i" -gt 30 ]; then
      echo "database migration failed"
      exit 1
    fi
    echo "waiting for database ($i)"
    sleep 2
  done
fi
exec npx tsx "$ENTRY"
