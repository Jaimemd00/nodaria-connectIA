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
3. En Connect IA: **Clientes n8n → Conectar n8n**.

## Mantenimiento

```bash
cd /srv/nodaria-connect
git pull && docker compose up -d --build                    # actualizar
docker compose logs -f api                                  # ver qué pasa
docker compose exec postgres pg_dump -U connect connect > /root/connect-$(date +%F).sql   # copia manual
```

Las copias diarias del droplet ya incluyen los volúmenes de Docker (Postgres y Shield).

Cuando Connect IA crezca (varios clientes reales o uso como producto), se mueve a su propio droplet copiando esos dos volúmenes, `.env` y `secrets/`.
