#!/usr/bin/env bash
# Restaura una copia hecha con backup.sh. Para todo, restaura y vuelve a arrancar.
# Uso: ./scripts/restore.sh /var/backups/nodaria-connect/connect-AAAAMMDD-HHMMSS.tar.gz
# Necesitas la MISMA clave maestra (secrets/shield_master_key) que había cuando se hizo la copia.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f "${1:-}" ] || { echo "Indica el fichero .tar.gz de la copia"; exit 1; }
set -a; . ./.env; set +a
read -r -p "Esto SUSTITUYE los datos actuales de Connect IA. Escribe RESTAURAR para seguir: " ok
[ "$ok" = "RESTAURAR" ] || exit 1
TMP="$(mktemp -d)"; trap 'rm -r "$TMP"' EXIT
tar -C "$TMP" -xzf "$1"

docker compose stop api shield
docker compose up -d postgres
sleep 3
docker compose exec -T postgres pg_restore -U "${POSTGRES_USER:-connect}" -d "${POSTGRES_DB:-connect}" --clean --if-exists < "$TMP/connect.pgdump"

# Shield está parado: copiamos sus ficheros al volumen con un contenedor de un solo uso.
docker run --rm -v nodaria-connect_shielddata:/data -v "$TMP":/backup:ro alpine sh -c \
  'cp /backup/shield.db /data/shield.db && cp /backup/signing_ed25519.pem /data/signing_ed25519.pem && rm -f /data/shield.db-wal /data/shield.db-shm && chown 10001 /data/*'
docker compose up -d
echo "Restaurado. Comprueba con: docker compose ps"
