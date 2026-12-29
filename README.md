# Nodaria Connect IA

Centro de operaciones de Nodaria Tech: **todo lo que mantenemos a cada cliente —sus n8n, sus agentes de IA, sus webs y la actividad de su negocio— en un solo panel, con avisos en el móvil, informes que demuestran su valor y un portal para el propio cliente.**

Connect IA no sustituye a n8n ni lo copia: los workflows se siguen construyendo y ejecutando en el n8n de cada cliente. Connect IA se pone por encima como intermediario.

- Lee cada n8n por su API pública y lo muestra todo junto.
- Enseña cada ejecución nodo a nodo, en vivo.
- Detecta qué agentes IA hay, con qué modelo y qué herramientas MCP usan.
- Permite actuar (activar, desactivar, reintentar, parar) con permisos, aprobaciones y auditoría.
- Vigila también lo que n8n no ve: webs, certificados SSL y señales de negocio de cualquier plataforma.
- Avisa (push, Telegram, webhook), mide el valor de cada automatización y lo cuenta en un informe mensual.
- Es un servidor MCP: Claude puede consultar y pedir acciones, que siempre aprueba una persona.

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

**Operación**
- **Panel:** fichas de estado (incidencias, webs, n8n, tiempo ahorrado este mes), actividad de 24 h, clientes y fallos recientes.
- **Avisos:** reglas (falla un workflow, cae un n8n, cae una web, caduca un certificado, deja de llegar una señal) que abren **incidencias** y se resuelven solas cuando el problema se arregla. Los fallos intermitentes no repiten avisos. Canales: **notificación push**, **Telegram** y **webhook firmado** (HMAC) para reenviar desde n8n por email o WhatsApp.
- **Workflows y vista de un workflow:** lienzo de solo lectura dibujado desde n8n, reproducción **nodo a nodo** de cada ejecución, en vivo mientras corre, y acciones con permisos. Panel «Este mes» con lo producido, el tiempo ahorrado y el coste de IA.
- **Agentes IA:** mapa por cliente de cada agente con su modelo, memoria y herramientas MCP.
- **Ejecuciones en vivo** de todos los clientes, con el nodo y el motivo de cada fallo.

**Clientes**
- **Fichas de cliente** (contacto, cuota de mantenimiento) que se crean solas al conectar su n8n, sus webs o sus señales.
- **Webs y APIs:** comprobación cada minuto, disponibilidad a 24 h y 30 días, tiempo de respuesta, días de certificado SSL y texto que debe aparecer. Confirma con un segundo intento antes de dar algo por caído.
- **Señales:** URL con token por fuente para que **cualquier plataforma** (n8n, WooCommerce, PrestaShop, Shopify, Stripe, cron…) avise de lo que pasa: pedidos, leads, copias. Solo se guarda el evento, un número y una etiqueta.
- **Informes mensuales** por cliente, listos para PDF: tareas realizadas, horas ahorradas y su valor, comparación con la cuota, coste de IA, disponibilidad de webs, incidencias y actividad del negocio.
- **Cobros:** cada tienda paga su mantenimiento desde su panel, con Stripe, y el dinero llega a la cuenta de la empresa. Guía en [docs/COBROS.md](docs/COBROS.md).
- **Portal del cliente:** enlace privado y revocable, sin cuenta, con el estado en vivo de sus servicios y su informe.

**Control**
- **Aprobaciones:** lo que pide un operador o un agente y Shield marca como «preguntar» queda pendiente y llega al móvil de los administradores con botones **Aprobar / Denegar**.
- **Connect IA como servidor MCP** (`/mcp`): 14 herramientas para Claude u otros agentes (resumen, clientes, incidencias, fallos, workflows, detalle de ejecución, webs, señales, informe mensual y peticiones de acción). Tokens personales de solo consulta o con permiso para pedir acciones.
- **Servidores MCP** propios con descubrimiento de herramientas y playground. **Secretos** cifrados. **Seguridad** con políticas y auditoría.

**Cuenta**
- **Perfil:** datos, contraseña, **verificación en dos pasos** (TOTP con códigos de recuperación), notificaciones de este dispositivo, dispositivos con la sesión guardada, tokens para agentes y **cerrar sesión** aquí o en todos los dispositivos.
- **Empresa:** datos fiscales y de contacto (salen en los informes), valor de la hora de trabajo y precios de IA.
- **Equipo:** roles (lector, operador, editor, administrador, propietario), alta con contraseña temporal y baja que corta sesiones, tokens y avisos.
- **App instalable (PWA)** en el móvil, con su icono, accesos directos y «mantener la sesión iniciada 30 días».

**Seguridad y privacidad (Connect Shield, en Python)**
- Claves de los n8n y tokens de los canales cifrados (AES-256-GCM en sobre); cada uso necesita un **permiso firmado Ed25519 de un solo uso**.
- Políticas por operación y auditoría encadenada y firmada; la sincronización usa lecturas silenciosas.
- De n8n solo se guarda la estructura de los workflows, estados, duraciones, el resumen del fallo y los tokens de IA. **Nunca el contenido de los datos.**
- Row Level Security forzada en Postgres; los monitores no pueden sondear la red interna.

## Pulso, Agente Connect y servidores VPS

- **Pulso:** pone a cada web una nota de 0 a 100 en seis pilares: operación, seguridad, velocidad, Google (SEO), legal y visibilidad en IA.
  - Todas las comprobaciones son pasivas. Los ficheros sensibles solo se buscan con autorización del cliente.
  - Cada aviso lleva qué pasa, qué riesgo tiene, cómo se arregla y su precio.
  - Saca las 5 mejoras más rentables y abre un aviso al móvil si aparece algo crítico.
- **Visibilidad en IA:** hace preguntas locales a ChatGPT, Claude, Gemini y Perplexity y mira si nombran al negocio y a sus competidores.
- **Sello «Web verificada»:** página pública y distintivo SVG. En público nunca dice qué falla.
- **Escáner gratuito:** en `#/escaner`. Es pasivo, analiza solo la portada, tiene límites por IP y al día, y recoge contactos con consentimiento.
- **Agente de guardia:** diagnostica cada aviso en lenguaje llano y propone el arreglo, que se aprueba desde el móvil.
- **Agente Connect:** el chat de la tienda.
  - Responde con el catálogo real (JSON, WooCommerce o sitemap) y la información de la tienda, y consulta pedidos en el n8n del cliente.
  - Puede pasar la conversación a una persona.
  - Los descuentos y las devoluciones los aprueba el dueño desde el móvil.
  - Funciona sin IA (modo básico) o con Claude o ChatGPT, con un límite de gasto al mes.
- **Servidores VPS:** disco, memoria y carga, enviados por un script de una línea en cron.
- **Informe y portal:** el informe mensual abre con el Pulso y suma la actividad del agente. El cliente pide arreglos desde su portal.
- **MCP:** herramientas nuevas para Claude: `pulso_cliente`, `avisos_seguridad`, `mejoras_seo`, `visibilidad_ia` y `agente_tienda`.

## Conectar el n8n de un cliente

1. En su n8n: **Settings → n8n API → Create an API key**, solo con estos permisos:
   `workflow:list`, `workflow:read`, `workflow:activate`, `workflow:deactivate`, `execution:list`, `execution:read`, `execution:retry`, `execution:stop`, `tag:list`.
   Con eso Connect IA no puede crear ni borrar workflows ni ver credenciales.
2. En el Nginx de su droplet, permite `/api/v1` solo desde la IP de Connect IA.
3. Recomendado en su n8n: `EXECUTIONS_DATA_SAVE_ON_PROGRESS=true`, para ver nodo a nodo las ejecuciones largas mientras corren.
4. En Connect IA: **Conexiones n8n → Conectar n8n**, con la URL y la clave. Se sincroniza al momento.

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
cd services/shield && python -m pytest -q        # 21 tests: cifrado, permisos, políticas, auditoría, TOTP
pnpm --filter @nodaria/connect-shared test       # 19 tests: lectura de n8n, métricas y nota Pulso
pnpm --filter @nodaria/connect-api test          # 32 tests: comprobaciones de Pulso, catálogo del agente, guardia y cobros
pnpm typecheck && pnpm build
node scripts/e2e.mjs                             # ~50 comprobaciones contra un n8n real (F2–F6)
node scripts/e2e-pulso.mjs                       # 67 comprobaciones: Pulso, VPS, escáner, sello y Agente Connect
node scripts/e2e-cobros.mjs                      # 34 comprobaciones de cobros con un Stripe simulado
```

## Desplegar

Guía paso a paso en [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md). En resumen:

```bash
./scripts/generar-env.sh         # .env y clave maestra aleatorios; imprime el código de instalación
docker compose up -d --build
```

Después, el sitio de Nginx de `infra/nginx/` y `certbot --nginx -d connect.nodariatech.es`.

**Guarda una copia de `secrets/shield_master_key` fuera del servidor.** Sin ella no se pueden descifrar las claves de los n8n.

## Conectar Claude (MCP)

En **Tu perfil → Acceso para agentes**, crea un token. Con Claude Code:

```bash
claude mcp add --transport http connect-ia https://connect.nodariatech.es/mcp --header "Authorization: Bearer cnx_…"
```

Cualquier otro cliente MCP: la misma URL y la cabecera `Authorization: Bearer <token>`.

## Siguientes pasos

- **Conector saliente opcional** junto a cada n8n: abre él la conexión, sin exponer puertos del cliente, y da tiempo real sin consultas periódicas.
- **Más conectores** con el mismo contrato que n8n: Make, Zapier y el CRM de Everest.
- **Producto (SaaS para agencias):** alta de espacios de trabajo, planes y facturación. Los datos ya están aislados por espacio.
