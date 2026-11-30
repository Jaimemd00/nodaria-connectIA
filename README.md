# Nodaria Connect IA

Plataforma interna de Nodaria Tech para **crear, editar, ejecutar y ver en vivo** flujos entre agentes de IA y servidores MCP. Está pensada desde el primer día para poder ofrecerse a clientes: datos separados por espacio de trabajo y seguridad en un servicio aparte.

Estado: **fase F0 terminada** y parte de F1 adelantada (lienzo, ejecución en vivo, catálogo MCP y aprobaciones).

## Qué hace hoy

- **Lienzo de flujos:** nodos de inicio, herramienta MCP, agente IA, condición (sí/no) y salida. Se arrastran, se conectan y se configuran desde un inspector. Cada guardado crea una versión nueva.
- **Ejecución en vivo:** los nodos cambian de estado y un pulso recorre cada conexión por la que pasan datos. La consola muestra cada paso al momento, por WebSocket. El historial vuelve a pintar ejecuciones pasadas sobre el lienzo.
- **Servidores MCP:** se registran por URL, se descubren sus herramientas (especificación MCP 2026-07-28, SDK oficial v2) y se vigila su estado cada pocos segundos. El riesgo de cada herramienta (lectura, escritura o destructiva) se deduce de sus anotaciones y se puede ajustar. Tiene un playground para probar herramientas sueltas.
- **Seguridad (Connect Shield, en Python):**
  - Los secretos se cifran en sobre: AES-256-GCM con una clave por espacio de trabajo, envuelta con una clave maestra que no vive en la base de datos.
  - Contraseñas con Argon2id.
  - Sesiones firmadas con Ed25519 que la API verifica con la clave pública.
  - Cada llamada a una herramienta necesita un **permiso firmado de un solo uso**, ligado al servidor, la herramienta y el hash exacto de sus argumentos. Los secretos se descifran solo al canjear ese permiso y nunca llegan al modelo ni a los logs.
  - Políticas por herramienta: permitir, pedir aprobación o denegar. Las destructivas siempre piden aprobación.
  - Registro de auditoría encadenado con SHA-256 y firmado: cualquier manipulación se detecta.
- **Aislamiento entre clientes:** Row Level Security forzada en Postgres. La API trabaja con un rol sin privilegios, así que una consulta que olvide filtrar por espacio de trabajo no ve datos de otro.
- **Aprobación humana:** un flujo que llega a una herramienta de escritura se pausa. Un administrador aprueba desde la consola y el flujo continúa desde ese punto.

## Estructura

```
apps/api           API núcleo (Fastify + TypeScript): auth, flujos, motor, pasarela MCP, WebSocket
apps/web           Interfaz (React 19 + React Flow 13 + Tailwind 4), responsive e instalable (PWA)
packages/shared    Esquemas y tipos compartidos (Zod): grafo, plantillas, eventos en vivo
packages/demo-mcp  Servidor MCP de demostración con 6 herramientas (lectura, escritura, destructiva)
services/shield    Connect Shield (Python + FastAPI): cifrado, firmas, permisos, políticas, auditoría
infra/nginx        Nginx del contenedor web y del droplet
scripts/e2e.mjs    Prueba de punta a punta contra servicios reales
```

## Arrancar en local

Requisitos: Node 22, pnpm 10, Python 3.12+ y Postgres 16+.

```bash
pnpm install
cp .env.example .env    # rellena SHIELD_SERVICE_TOKEN y SHIELD_MASTER_KEY (los comandos para generarlos están en el fichero)

# 1. Shield
cd services/shield && python3 -m venv .venv && . .venv/bin/activate && pip install -e ".[dev]"
set -a; . ../../.env; set +a
uvicorn shield.main:app_factory --factory --port 4100

# 2. Servidor MCP de demostración (otra terminal)
PORT=4200 DEMO_MCP_TOKEN=demo-token-123 pnpm dev:demo-mcp

# 3. API (otra terminal; aplica las migraciones al arrancar)
pnpm dev:api

# 4. Web (otra terminal) → http://localhost:5173
pnpm dev:web
```

La primera vez, la web pide crear el espacio de trabajo y la cuenta propietaria. Para probarlo todo:

1. En **Secretos**, guarda `DEMO_MCP_TOKEN` con el valor `demo-token-123`.
2. En **Servidores MCP**, añade `http://127.0.0.1:4200/mcp` con ese secreto.
3. Crea un flujo.

O lanza la prueba automática, que monta un flujo de triaje con rama y aprobación:

```bash
node scripts/e2e.mjs
```

Sin `ANTHROPIC_API_KEY`, los nodos de agente devuelven una respuesta simulada; con ella, usan Claude.

## Tests

```bash
cd services/shield && python -m pytest -q      # 18 tests de criptografía, permisos, políticas y auditoría
pnpm --filter @nodaria/connect-shared test     # validación de grafos y plantillas
pnpm typecheck && pnpm build
node scripts/e2e.mjs                           # 23 comprobaciones de punta a punta
```

## Desplegar en un droplet

Cada proyecto va en su propio droplet; el VPS de la Nodaria API no se toca.

```bash
cp .env.example .env    # POSTGRES_PASSWORD, SHIELD_SERVICE_TOKEN, ANTHROPIC_API_KEY
mkdir -p secrets && python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())" > secrets/shield_master_key
chmod 600 secrets/shield_master_key
docker compose up -d --build            # añade --profile demo para el servidor MCP de demostración
```

Después, copia `infra/nginx/connect.nodariatech.es.conf` al Nginx del host y ejecuta `certbot --nginx -d connect.nodariatech.es`. Solo el contenedor `web` expone un puerto, y solo en `127.0.0.1:8080`.

**Guarda una copia de `secrets/shield_master_key` fuera del servidor.** Sin ella no se pueden descifrar los secretos.

## Próximos pasos (hoja de ruta)

- **F1:**
  - Motor en workers con BullMQ y eventos por Redis (la interfaz del bus ya está preparada).
  - Agentes con uso de herramientas MCP propio.
  - Servidores stdio en contenedores sin red.
  - Bucles y ramas en paralelo.
- **F2:**
  - Editor de políticas por agente y por flujo (el motor de Shield ya lo soporta).
  - Repetición animada de ejecuciones.
  - Rotación de claves desde la interfaz.
  - mTLS entre API y Shield.
- **F3:**
  - Disparadores por cron y webhook.
  - Nodo de n8n.
  - Costes y tokens por flujo.
  - Plantillas exportables como base de la Nodaria API.
  - CLI `nodaria connect`.
- **F4:**
  - Alta de clientes y pagos.
  - Edición colaborativa.
  - App de escritorio con Tauri.
