# Guía de uso de Connect IA

Tres partes: para el equipo de Nodaria, para el cliente y para vender.

---

## 1. Para el equipo de Nodaria

### Dar de alta a un cliente nuevo (unos 15 minutos)

1. **Pulso → Añadir web.** Rellena el cliente, la dirección y la ciudad, y marca si es una tienda.
   - En «cómo la llama la gente» pon el nombre comercial; en competidores, 2 o 3 de su zona.
   - Marca **autorizado por contrato** solo si el cliente ha firmado la cláusula. Sin ella, Pulso se limita a lo que vería un buscador.
2. Connect IA analiza la web al momento y crea solo el monitor de la web. En uno o dos minutos tienes la nota.
3. **Pulso → la web → ¿Te recomienda la IA?** Añade de 3 a 5 preguntas como las haría un cliente («¿Dónde comprar ropa infantil en Écija?») y pulsa **Medir ahora**.
4. Si tiene servidor propio: **Servidores VPS → Añadir servidor** y pega las dos líneas en el servidor.
5. Si tiene n8n: **Conexiones n8n** (como siempre).
6. **Clientes → el cliente → Portal**: copia el enlace y mándaselo.

### Cada mañana (5 minutos)

- **Avisos:** cada aviso trae el diagnóstico del **agente de guardia** y, si hay un arreglo seguro, una petición en **Aprobaciones**.
- **Pulso → Arreglos pedidos:** lo que han pedido los clientes desde su portal, con su precio. Cambia el estado a «Aceptada» y después a «Hecha».
- **Agente Connect:** las conversaciones que esperan a una persona salen arriba. Se contestan desde ahí y el cliente lo ve en el chat.

### Qué significa cada color

| Nota | Estado | Qué hacer |
| --- | --- | --- |
| 85–100 | En forma | Nada urgente: enseñarlo en el informe |
| 70–84 | Bien, con mejoras | Ofrecer las mejoras del mes |
| 50–69 | Necesita atención | Llamar al cliente con «Lo primero que haría» |
| 0–49 | En riesgo | Hay algo crítico: arreglarlo antes de vender nada más |

Gravedades: **crítico** (arreglar hoy), **alto** (esta semana), **medio** (este mes), **leve** (cuando se pueda).

### Agente Connect: poner un agente en una tienda

1. **Agente Connect → Crear agente.** Rellena:
   - la información de la tienda, un tema por párrafo (envíos, devoluciones, horario, dirección, pagos);
   - el catálogo: el JSON propio, la Store API de WooCommerce (`/wp-json/wc/store/v1/products`) o el sitemap.
2. Empieza en **modo básico**, que no tiene coste de IA. Pruébalo en «Probar el agente» con las preguntas de ejemplo.
3. Si quieres conversación natural, guarda la clave en **Secretos** y cambia a Claude o ChatGPT. Pon un **gasto máximo al mes**: al llegar, el agente sigue en modo básico.
4. Añade la web de la tienda en «Webs donde puede funcionar» y pega la línea `<script>` antes de `</body>`.
5. Para el estado de pedidos, crea en el n8n del cliente un webhook.
   - Recibe `{ numero, email }` y responde con el estado.
   - Pega su dirección en «Estado de pedidos».

Lo que el agente **no puede hacer solo**: descuentos, devoluciones, reservas y excepciones. Te llega al móvil con Aprobar o Denegar, y el cliente ve la respuesta en el chat.

### Claude con Connect IA

Con el MCP conectado puedes pedirle:

- «Dame el Pulso de Globo y prepárame un correo con las tres mejoras» (`pulso_cliente`);
- «¿Qué avisos de seguridad tiene EUREKA?» (`avisos_seguridad`);
- «¿Nos recomienda ChatGPT en Écija?» (`visibilidad_ia`);
- «¿Qué ha preguntado la gente al agente esta semana?» (`agente_tienda`).

---

## 2. Para el cliente (se le puede mandar tal cual)

**Tu portal** es un enlace privado; no lo compartas fuera de tu empresa. En él ves:

- **Si todo funciona ahora:** tus webs y tus automatizaciones.
- **Tu Pulso:** una nota de 0 a 100 de tu presencia digital. La línea de latidos tiene seis picos, uno por pilar: cuanto más alto, mejor.
- **Lo que te recomendamos mejorar**, con lo que cuesta. Pulsa **«¿Lo arregla Nodaria?»** y nos llega al momento.
- **El informe del mes**, que puedes descargar en PDF.

Si tienes el **asistente en tu web**:

- Responde solo sobre tallas, stock, envíos y pedidos.
- Cuando alguien pide un descuento o una devolución, te llega al móvil para que decidas tú.
- Si un cliente quiere hablar con una persona, te avisa.

---

## 3. Para vender

**El gancho:** el escáner gratuito en `connect.nodariatech.es/#/escaner`, enlazado desde nodariatech.es. El visitante ve su nota y sus 3 problemas más graves. Si deja su email, te llega al móvil.

**La reunión (30 minutos):**

1. Abre Pulso con la web del cliente y deja que la línea de pulso se dibuje sola.
2. Enseña «Lo primero que haría»: son 5 cosas, con precio cerrado.
3. Enseña «¿Te recomienda la IA?» con una pregunta de su zona. Es lo que más sorprende.
4. Cierra con los planes:

| Plan | Qué lleva | Precio orientativo |
| --- | --- | --- |
| Esencial | Mantenimiento + vigilancia 24/7 + avisos + informe | 79 €/mes |
| Profesional | Esencial + seguridad + SEO con las 5 mejoras + portal + sello | 119 €/mes |
| Premium | Profesional + visibilidad en IA + agente de guardia + horas de SEO | 179 €/mes |
| Agente Connect | Asistente en la tienda | 300–800 € de puesta en marcha + 49–99 €/mes |

**Con clientes actuales:**

1. Pásalos al Esencial a su precio actual.
2. Dales el Profesional gratis dos meses.
3. Con el segundo informe delante, propón quedarse en el Profesional.

**Lo que no se promete:** el sello no es una certificación legal, y Pulso no hace pruebas de intrusión (eso es un servicio aparte, con contrato).
