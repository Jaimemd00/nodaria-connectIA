# Desplegar Connect IA en el droplet de Nodaria

Droplet compartido con la Nodaria API, Verdaccio y el portfolio (2 GB de RAM y 2 GB de swap). Connect IA va entero en Docker y solo expone el panel en `127.0.0.1:8080`, así que no toca nada de lo que ya hay.

Memoria máxima reservada por Connect IA:

| Contenedor | Límite |
| --- | --- |
| api | 384 MB |
| postgres | 256 MB |
| shield | 192 MB |
| web | 64 MB |
| **Total** | **896 MB** |

En reposo debería usar bastante menos. Compruébalo con `docker stats --no-stream`.

## 1. DNS

En Cloudflare, crea un registro **A** `connect` → `165.22.183.6`. Puede ir con el proxy naranja activado: los WebSockets funcionan.

## 2. Código

```bash
cd /srv
git clone git@github.com:Jaimemd00/nodaria-connectIA.git nodaria-connect
cd nodaria-connect
```

Si el clon falla por permisos, añade la clave SSH del servidor como *deploy key* (solo lectura) en GitHub: Settings → Deploy keys del repositorio.

## 3. Secretos

```bash
./scripts/generar-env.sh
```

Crea `.env` y `secrets/shield_master_key` con valores aleatorios y permisos 600 (la clave maestra pertenece al usuario 10001, el de Shield dentro del contenedor, para que pueda leerla). Al terminar imprime el **código de instalación**: apúntalo para el paso 6.

Guarda una copia de la clave maestra fuera del servidor, por ejemplo en tu gestor de contraseñas:

```bash
cat secrets/shield_master_key
```

## 4. Arrancar

```bash
docker compose up -d --build     # la primera vez tarda unos minutos
docker compose ps                # todo en "running" / "healthy"
docker compose exec api wget -qO- http://127.0.0.1:4000/health   # {"ok":true,"shield":"ok","db":"ok"}
```

## 5. Nginx y HTTPS

```bash
cp infra/nginx/connect.nodariatech.es.conf /etc/nginx/sites-available/
ln -s /etc/nginx/sites-available/connect.nodariatech.es.conf /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
certbot --nginx -d connect.nodariatech.es
```

## 6. Primera entrada

Abre https://connect.nodariatech.es y crea la cuenta propietaria con el código de instalación del paso 3. Solo se puede hacer una vez: después, la web pide iniciar sesión.

## 7. Cortafuegos

```bash
ufw status
```

Solo deberían estar abiertos 22, 80 y 443. Docker no publica nada más porque el panel escucha en 127.0.0.1.

## 8. Conectar el n8n de un cliente

1. En su n8n: **Settings → n8n API → Create an API key**, solo con estos permisos:
   `workflow:list`, `workflow:read`, `workflow:activate`, `workflow:deactivate`, `execution:list`, `execution:read`, `execution:retry`, `execution:stop`, `tag:list`.
2. En el Nginx de su droplet, limita la API de n8n a la IP de Connect IA:
   ```nginx
   location /api/v1/ {
     allow 165.22.183.6;
     deny all;
     proxy_pass http://127.0.0.1:5678;   # el mismo destino que el resto de su n8n
   }
   ```
3. En Connect IA: **Conexiones n8n → Conectar n8n**.

## 9. Avisos en el móvil

1. Abre Connect IA en el móvil. En iPhone: **Compartir → Añadir a pantalla de inicio** y ábrelo desde el icono (Apple solo permite notificaciones a las apps instaladas). En Android, Chrome ofrece **Instalar app**.
2. Entra marcando **Mantener la sesión iniciada en este dispositivo**.
3. **Tu perfil → Notificaciones → Activar avisos aquí**, y **Enviar prueba**.
4. **Avisos → Canales → Notificación en el móvil**, y **Avisos → Reglas → Crear las recomendadas**.

Las claves de las notificaciones (VAPID) se generan solas en el primer arranque y se guardan en la base de datos.

## 10. Conectar Claude

En **Tu perfil → Acceso para agentes**, crea un token y sigue el comando que aparece. Lo que Claude pida hacer llega a **Aprobaciones** y a tu móvil.

## 11. Pulso, servidores VPS y Agente Connect

- **Pulso:** no hace falta configurar nada para empezar. Opcional, en `.env`: `PAGESPEED_API_KEY` (más cupo de Google) y `SAFE_BROWSING_API_KEY` (listas negras). Marca «autorizado por contrato» solo en las webs con la cláusula firmada: así se buscan ficheros sensibles.
- **Visibilidad en IA y Agente Connect con IA:** guarda en **Secretos** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` o `PERPLEXITY_API_KEY`. Nunca en el `.env`.
- **Escáner gratuito:** está en `https://connect.nodariatech.es/#/escaner`. Enlázalo desde nodariatech.es. Los contactos llegan a **Pulso → Contactos del escáner** y al móvil.
- **Servidores VPS:** **Servidores VPS → Añadir servidor** y pega en el servidor (como root) las dos líneas que aparecen. El script solo envía disco, memoria y carga cada minuto.
- **Agente Connect:** crea el agente, pruébalo en el panel, añade la web de la tienda en «Webs donde puede funcionar» y pega la línea `<script …>` antes de `</body>`.

## Mantenimiento

```bash
cd /srv/nodaria-connect
git pull && docker compose up -d --build      # actualizar (las migraciones se aplican solas)
docker compose logs -f api                    # ver qué pasa
```

### Copias de seguridad

`scripts/backup.sh` guarda en `/var/backups/nodaria-connect` un `.tar.gz` con la base de datos, el almacén de Shield y su clave de firma. Conserva las 14 últimas. Prográmalo cada noche:

```bash
crontab -e
15 3 * * * cd /srv/nodaria-connect && ./scripts/backup.sh >> /var/log/connect-backup.log 2>&1
```

La copia **no** incluye la clave maestra: sin ella los secretos de la copia no se pueden descifrar, así que una copia robada sola no sirve de nada. Guarda la clave en tu gestor de contraseñas y, si quieres, sube las copias fuera del droplet (DigitalOcean Spaces, otro servidor).

Para restaurar: `./scripts/restore.sh /var/backups/nodaria-connect/connect-AAAAMMDD-HHMMSS.tar.gz` (pide confirmación).

### Rotar la clave maestra

Hazlo si sospechas que la clave se ha filtrado, o una vez al año. Los secretos no se tocan: solo se vuelven a envolver las claves de datos.

```bash
./scripts/backup.sh                                   # por si acaso
openssl rand -base64 32 > secrets/shield_master_key.nueva
chown 10001 secrets/shield_master_key.nueva && chmod 600 secrets/shield_master_key.nueva
docker compose stop api shield
docker compose run --rm -v ./secrets/shield_master_key.nueva:/run/secrets/nueva:ro shield python -m shield.rotate_kek /run/secrets/nueva
mv secrets/shield_master_key.nueva secrets/shield_master_key
docker compose up -d
```

Guarda la clave nueva en el gestor y borra la antigua.

### Cuenta propietaria

Activa la verificación en dos pasos en **Tu perfil** nada más entrar y guarda los códigos de recuperación. Si pierdes el móvil, entra con uno de ellos.

Cuando Connect IA crezca (varios clientes reales o uso como producto), se mueve a su propio droplet copiando una copia de seguridad, `.env` y `secrets/`.
