# Nodaria Connect IA

Panel interno de Nodaria Tech para **ver, vigilar y gobernar los n8n de nuestros clientes y los agentes de IA que viven en ellos**, desde un solo sitio.

Connect IA no sustituye a n8n ni lo copia: los workflows se siguen construyendo y ejecutando en el n8n de cada cliente. Connect IA se pone por encima como intermediario.

- Lee cada n8n por su API pública y lo muestra todo junto.
- Enseña cada ejecución nodo a nodo, en vivo.
- Detecta qué agentes IA hay, con qué modelo y qué herramientas MCP usan.
- Permite actuar (activar, desactivar, reintentar, parar) con permisos, aprobaciones y auditoría.

## Cómo encaja

```
                     ┌──────────────────────────────┐
  Equipo Nodaria ──▶ │  Connect IA (droplet propio) │
                     │  panel · API · Shield        │
                     └──────┬────────┬────────┬─────┘
            HTTPS, solo     │        │        │   API pública de n8n
            desde la IP de  ▼        ▼        ▼   (clave con permisos mínimos)
            Connect IA   n8n de   n8n de   n8n de
                         Everest  Globo    cliente N   ← cada uno en el droplet de su cliente
```

Cada cliente mantiene su propio n8n en su servidor: sus datos y credenciales no salen de ahí. Para darlo de alta en Connect IA basta su URL y una clave de API.

## Qué hace hoy

- **Panel:**
  - Estado de cada n8n (conectado, sin respuesta o clave rechazada) con su latencia.
  - Actividad de las últimas 24 horas.
  - Fallos recientes de todos los clientes.
- **Workflows:** los de todos los clientes en una lista, con su disparador, sus agentes IA, si exponen MCP, la última ejecución y los errores de 24 horas.
- **Vista de un workflow:**
  - Se dibuja en solo lectura a partir de su JSON de n8n, incluidos los subnodos de IA (modelo, memoria, herramientas).
  - Al elegir una ejecución, se **reproduce nodo a nodo**: estado, duración, elementos por salida, la rama que se tomó y, si falló, en qué nodo y por qué.
  - Si la ejecución sigue en marcha, se va actualizando.
  - Desde aquí se activa, desactiva, reintenta, para o se abre en n8n.
- **Ejecuciones en vivo:** las nuevas aparecen solas, de todos los clientes, con filtros por cliente y por estado.
- **Agentes IA:** mapa por cliente de cada agente con su modelo, su memoria y sus herramientas, señalando cuáles son MCP y contra qué servidor. Incluye también los workflows que exponen herramientas por MCP (nodo MCP Server Trigger).
- **Servidores MCP:** catálogo propio de servidores MCP con descubrimiento de herramientas, nivel de riesgo y playground.
- **Seguridad (Connect Shield, en Python):**
  - La clave de API de cada n8n se guarda cifrada (AES-256-GCM en sobre).
  - Cada uso de esa clave necesita un **permiso firmado (Ed25519) de un solo uso** para esa operación concreta.
  - Las escrituras sobre n8n pasan por políticas y quedan en una auditoría encadenada y firmada: por defecto piden aprobación, y un administrador que pulsa el botón la da.
  - La sincronización automática usa lecturas "silenciosas" para no llenar la auditoría.
- **Privacidad:** de n8n solo se guarda la estructura de los workflows (con una lista blanca de parámetros sin secretos) y el estado y la duración de las ejecuciones. **Nunca el contenido de los datos.** Las respuestas de n8n no se reenvían tal cual.
- **Aislamiento:** Row Level Security forzada en Postgres para preparar el uso multi-cliente.

## Conectar el n8n de un cliente

1. En su n8n: **Settings → n8n API → Create an API key**, solo con estos permisos:
   `workflow:list`, `workflow:read`, `workflow:activate`, `workflow:deactivate`, `execution:list`, `execution:read`, `execution:retry`, `execution:stop`, `tag:list`.
   Con eso Connect IA no puede crear ni borrar workflows ni ver credenciales.
2. En el Nginx de su droplet, permite `/api/v1` solo desde la IP de Connect IA.
3. Recomendado en su n8n: `EXECUTIONS_DATA_SAVE_ON_PROGRESS=true`, para ver nodo a nodo las ejecuciones largas mientras corren.
4. En Connect IA: **Clientes n8n → Conectar n8n**, con la URL y la clave. Se sincroniza al momento.

## Estructura

```
apps/api            API (Fastify + TS): auth, sincronización con n8n, acciones, catálogo MCP, WebSocket
apps/web            Panel (React 19 + React Flow 13 + Tailwind 4), responsive e instalable (PWA)
packages/shared     Lectura de n8n: grafo, agentes, MCP y ejecuciones nodo a nodo (con tests sobre JSON real)
packages/demo-mcp   Servidor MCP de demostración
services/shield     Connect Shield (Python + FastAPI): cifrado, firmas, permisos, políticas, auditoría
scripts/            Prueba de punta a punta y workflows de demostración para un n8n de pruebas
infra/nginx         Nginx del contenedor web y del droplet
```

## Arrancar en local

Requisitos: Node 22, pnpm 10, Python 3.12+, Postgres 16+ y un n8n de pruebas (nunca el de un cliente).

```bash
pnpm install
cp .env.example .env    # rellena SHIELD_SERVICE_TOKEN y SHIELD_MASTER_KEY (los comandos están en el fichero)

# Shield
cd services/shield && python3 -m venv .venv && . .venv/bin/activate && pip install -e ".[dev]"
set -a; . ../../.env; set +a; uvicorn shield.main:app_factory --factory --port 4100

# En otras terminales
pnpm dev:api      # aplica las migraciones al arrancar
pnpm dev:web      # http://localhost:5173
```

Para llenar un n8n de pruebas con los workflows de demostración y probarlo todo:

```bash
N8N_URL=http://127.0.0.1:5678 N8N_OWNER_EMAIL=... N8N_OWNER_PASSWORD=... \
  python3 scripts/n8n-demo-seed.py [--setup] --api-key-file /tmp/n8n_key
N8N_API_KEY=$(cat /tmp/n8n_key) node scripts/e2e.mjs
```

## Tests

```bash
cd services/shield && python -m pytest -q        # 19 tests: cifrado, permisos, políticas, auditoría
pnpm --filter @nodaria/connect-shared test       # 8 tests de lectura de n8n con workflows reales
pnpm typecheck && pnpm build
node scripts/e2e.mjs                             # 23 comprobaciones contra un n8n real
```

## Desplegar

Connect IA va en su propio droplet. El VPS de la Nodaria API no se toca.

```bash
cp .env.example .env    # POSTGRES_PASSWORD, SHIELD_SERVICE_TOKEN
mkdir -p secrets && python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())" > secrets/shield_master_key
chmod 600 secrets/shield_master_key
docker compose up -d --build
```

Después, copia `infra/nginx/connect.nodariatech.es.conf` al Nginx del host y ejecuta `certbot --nginx -d connect.nodariatech.es`.

**Guarda una copia de `secrets/shield_master_key` fuera del servidor.** Sin ella no se pueden descifrar las claves de los n8n.

## Siguientes pasos

- **Agentes externos a través de Connect IA:** que Claude u otros agentes lancen workflows de un cliente vía el MCP de instancia de su n8n, pasando por Connect IA para que Shield autorice y audite cada llamada.
- **Alertas:** aviso por email o Telegram cuando falle un workflow crítico de un cliente.
- **Conector saliente opcional:** un contenedor junto a cada n8n que abre él la conexión, para no exponer ningún puerto del cliente y tener tiempo real sin consultas periódicas.
- **Acceso de clientes:** cada cliente ve solo su espacio. Los datos ya están separados por espacio de trabajo.
