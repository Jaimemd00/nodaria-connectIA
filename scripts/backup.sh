#!/usr/bin/env bash
# Copia de seguridad de Connect IA: base de datos (Postgres) y almacén de Shield (claves envueltas,
# políticas y auditoría). NO incluye la clave maestra: esa vive en tu gestor de contraseñas.
#
# Uso:   ./scripts/backup.sh [carpeta]          (por defecto /var/backups/nodaria-connect)
# Cron:  15 3 * * * cd /srv/nodaria-connect && ./scripts/backup.sh >> /var/log/connect-backup.log 2>&1
# Guarda 14 copias; las más antiguas se borran solas.
set -euo pipefail
cd "$(dirname "$0")/.."
DEST="${1:-/var/backups/nodaria-connect}"
KEEP="${KEEP:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DEST"
chmod 700 "$DEST"
set -a; . ./.env; set +a
TMP="$(mktemp -d)"
trap 'rm -r "$TMP"' EXIT

# 1. Postgres: volcado consistente sin parar nada.
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-connect}" -d "${POSTGRES_DB:-connect}" -Fc > "$TMP/connect.pgdump"

# 2. Shield: copia en caliente de SQLite con su propia API de backup (segura aunque esté escribiendo).
docker compose exec -T shield python -c "
import sqlite3, sys
src = sqlite3.connect('/data/shield.db'); dst = sqlite3.connect('/tmp/shield-backup.db')
src.backup(dst); dst.close()
sys.stdout.buffer.write(open('/tmp/shield-backup.db','rb').read())
" > "$TMP/shield.db"
docker compose exec -T shield cat /data/signing_ed25519.pem > "$TMP/signing_ed25519.pem"

tar -C "$TMP" -czf "$DEST/connect-$STAMP.tar.gz" .
chmod 600 "$DEST/connect-$STAMP.tar.gz"
echo "$(date -Is) copia creada: $DEST/connect-$STAMP.tar.gz ($(du -h "$DEST/connect-$STAMP.tar.gz" | cut -f1))"

# 3. Rotación: conserva las $KEEP más recientes.
ls -1t "$DEST"/connect-*.tar.gz | tail -n +"$((KEEP + 1))" | while read -r old; do rm -- "$old"; done
