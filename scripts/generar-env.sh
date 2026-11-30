#!/usr/bin/env bash
# Genera .env y secrets/shield_master_key para producción, con valores aleatorios.
# No sobrescribe nada que ya exista. Uso (desde la raíz del repo): ./scripts/generar-env.sh
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077

rand() { openssl rand -base64 "$1" | tr -d '/+=\n' | cut -c1-"$2"; }

if [ -f .env ]; then
  echo "Ya existe .env: no lo toco."
else
  setup=$(rand 24 32)
  cat > .env <<EOF
POSTGRES_USER=connect
POSTGRES_PASSWORD=$(rand 32 40)
POSTGRES_DB=connect
SHIELD_SERVICE_TOKEN=$(rand 48 64)
PUBLIC_URL=https://connect.nodariatech.es
SETUP_TOKEN=${setup}
N8N_SYNC_INTERVAL_MS=5000
N8N_WORKFLOWS_SYNC_MS=60000
WEB_PORT=8080
EOF
  echo ".env creado."
  echo
  echo "Código de instalación (lo pedirá la web al crear la cuenta propietaria):"
  echo "  ${setup}"
fi

mkdir -p secrets
if [ -f secrets/shield_master_key ]; then
  echo "Ya existe secrets/shield_master_key: no lo toco."
else
  openssl rand -base64 32 > secrets/shield_master_key
  echo "Clave maestra creada en secrets/shield_master_key."
  echo "IMPORTANTE: guarda una copia fuera del servidor (gestor de contraseñas). Sin ella no se pueden descifrar las claves de los n8n."
fi
chmod 600 .env secrets/shield_master_key
# Shield corre sin root (uid 10001) y Docker monta el secreto con los permisos del fichero:
# tiene que poder leerlo, pero nadie más.
chown 10001 secrets/shield_master_key
