#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ "${DATABASE_URL:-}" != file:/* ]]; then
  echo "[entrypoint] Set DATABASE_URL to an absolute SQLite file URL." >&2
  exit 1
fi
db_file="${DATABASE_URL#file:}"
db_file="${db_file%%\?*}"
mkdir -p "$(dirname "$db_file")"

# A fresh Compose install needs no .env file. Never replace missing keys on
# an existing database because its encrypted environment values need the originals.
if [[ -z "${AUTH_SECRET:-}" && -z "${ENVIRONMENT_SECRET_KEY:-}" ]]; then
  keys=/data/secrets/keys
  if [[ ! -e "$keys" ]]; then
    if [[ -s "$db_file" ]]; then
      echo "[entrypoint] Restore app-secrets or provide the original AUTH_SECRET and ENVIRONMENT_SECRET_KEY in .env." >&2
      exit 1
    fi
    node -e '
      const { randomBytes } = require("node:crypto");
      const key = () => randomBytes(32).toString("hex");
      require("node:fs").writeFileSync(process.argv[1], key() + "\n" + key() + "\n", { flag: "wx", mode: 0o600 });
    ' "$keys"
  fi
  # Read plain values without evaluating file contents as shell commands.
  if ! { IFS= read -r AUTH_SECRET && IFS= read -r ENVIRONMENT_SECRET_KEY; } < "$keys"; then
    echo "[entrypoint] Cannot read generated keys. Restore the app-secrets volume." >&2
    exit 1
  fi
  export AUTH_SECRET ENVIRONMENT_SECRET_KEY
fi

AUTH_SECRET=${AUTH_SECRET:-}
ENVIRONMENT_SECRET_KEY=${ENVIRONMENT_SECRET_KEY:-}
if (( ${#AUTH_SECRET} < 32 || ${#ENVIRONMENT_SECRET_KEY} < 32 )) || [[ "$AUTH_SECRET" == "$ENVIRONMENT_SECRET_KEY" ]]; then
  echo "[entrypoint] Set both secrets to independent values of at least 32 characters, or leave both unset for automatic generation." >&2
  exit 1
fi

touch "$db_file"
echo "[entrypoint] Applying Prisma migrations..."
./node_modules/.bin/prisma migrate deploy
exec "$@"
