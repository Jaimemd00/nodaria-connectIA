"""Crea en un n8n de PRUEBAS los workflows de demostración que usa scripts/e2e.mjs.

Uso: N8N_URL=http://127.0.0.1:5678 N8N_OWNER_EMAIL=... N8N_OWNER_PASSWORD=... python3 scripts/n8n-demo-seed.py [--setup] [--api-key-file ruta]
  --setup          crea el propietario (n8n recién instalado, por ejemplo en CI)
  --api-key-file   crea una clave de API con permisos mínimos y la guarda en ese fichero
No lo ejecutes contra el n8n de un cliente."""
import json, http.cookiejar, urllib.request

import os
BASE = os.environ.get("N8N_URL", "http://127.0.0.1:5678")
cj = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))

def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"content-type": "application/json", "browser-id": "seed"})
    try:
        return json.loads(op.open(req).read() or b"{}")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {path} -> {e.code}: {e.read()[:400]}")

import sys
EMAIL, PASSWORD = os.environ["N8N_OWNER_EMAIL"], os.environ["N8N_OWNER_PASSWORD"]
if "--setup" in sys.argv:
    # n8n recién instalado (CI): crea el propietario.
    call("POST", "/rest/owner/setup", {"email": EMAIL, "firstName": "Nodaria", "lastName": "CI", "password": PASSWORD})
call("POST", "/rest/login", {"emailOrLdapLoginId": EMAIL, "password": PASSWORD})

def node(name, type_, pos, params=None, version=1, **extra):
    return {"id": name.lower().replace(" ", "-"), "name": name, "type": type_, "typeVersion": version,
            "position": pos, "parameters": params or {}, **extra}

def main(*pairs):
    conns = {}
    for src, dst, *rest in pairs:
        idx = rest[0] if rest else 0
        out = conns.setdefault(src, {}).setdefault("main", [])
        while len(out) <= idx:
            out.append([])
        out[idx].append({"node": dst, "type": "main", "index": 0})
    return conns

def ai(conns, src, dst, kind):
    conns.setdefault(src, {}).setdefault(kind, [[]])[0].append({"node": dst, "type": kind, "index": 0})
    return conns

def setnode(name, pos, fields):
    return node(name, "n8n-nodes-base.set", pos, {
        "assignments": {"assignments": [{"id": f"a{i}", "name": k, "value": v, "type": "string"} for i, (k, v) in enumerate(fields.items())]},
        "options": {}}, version=3.4)

def ifnode(name, pos, left, op_, right):
    return node(name, "n8n-nodes-base.if", pos, {
        "conditions": {"options": {"caseSensitive": True, "leftValue": "", "typeValidation": "loose", "version": 2},
                       "conditions": [{"id": "c1", "leftValue": left, "rightValue": right,
                                       "operator": {"type": "number", "operation": op_}}],
                       "combinator": "and"},
        "options": {}}, version=2.2)

workflows = []

# 1. Globo: pedidos (webhook → formatear → ¿pedido grande?)
workflows.append({
    "name": "Globo · Aviso de pedidos nuevos",
    "nodes": [
        node("Pedido recibido", "n8n-nodes-base.webhook", [0, 300], {"httpMethod": "POST", "path": "globo-pedido", "responseMode": "onReceived", "options": {}}, version=2, webhookId="globo-pedido"),
        setnode("Preparar datos", [260, 300], {"cliente": "={{ $json.body.cliente }}", "importe": "={{ $json.body.importe }}"}),
        ifnode("¿Pedido grande?", [520, 300], "={{ Number($json.importe) }}", "gt", 100),
        setnode("Avisar a tienda", [780, 200], {"mensaje": "=Pedido grande de {{ $json.cliente }}: {{ $json.importe }} €"}),
        node("Sin aviso", "n8n-nodes-base.noOp", [780, 400]),
    ],
    "connections": main(("Pedido recibido", "Preparar datos"), ("Preparar datos", "¿Pedido grande?"),
                        ("¿Pedido grande?", "Avisar a tienda", 0), ("¿Pedido grande?", "Sin aviso", 1)),
    "settings": {"executionOrder": "v1"},
})

# 2. Nodaria: comprobación periódica que a veces falla.
#    Llama al /healthz del propio n8n (siempre existe) y falla a propósito en los minutos impares.
workflows.append({
    "name": "Nodaria · Comprobación de servicios",
    "nodes": [
        node("Cada minuto", "n8n-nodes-base.scheduleTrigger", [0, 300], {"rule": {"interval": [{"field": "minutes", "minutesInterval": 1}]}}, version=1.2),
        node("Comprobar n8n", "n8n-nodes-base.httpRequest", [260, 300], {"url": "http://127.0.0.1:5678/healthz", "options": {}}, version=4.2),
        ifnode("¿Minuto par?", [520, 300], "={{ $now.minute % 2 }}", "equals", 0),
        setnode("Todo correcto", [780, 200], {"estado": "ok"}),
        node("Alerta de caída", "n8n-nodes-base.stopAndError", [780, 400], {"errorMessage": "La comprobación ha detectado un servicio sin respuesta"}),
    ],
    "connections": main(("Cada minuto", "Comprobar n8n"), ("Comprobar n8n", "¿Minuto par?"),
                        ("¿Minuto par?", "Todo correcto", 0), ("¿Minuto par?", "Alerta de caída", 1)),
    "settings": {"executionOrder": "v1"},
})

# 3. Everest: agente IA con modelo, memoria y herramientas MCP
c = main(("Lead recibido", "Agente clasificador"), ("Agente clasificador", "Guardar en CRM"))
ai(c, "Modelo Claude", "Agente clasificador", "ai_languageModel")
ai(c, "Memoria", "Agente clasificador", "ai_memory")
ai(c, "Herramientas Nodaria (MCP)", "Agente clasificador", "ai_tool")
workflows.append({
    "name": "Everest · Clasificador de leads hipotecarios",
    "nodes": [
        node("Lead recibido", "n8n-nodes-base.webhook", [0, 300], {"httpMethod": "POST", "path": "everest-lead", "responseMode": "onReceived", "options": {}}, version=2, webhookId="everest-lead"),
        node("Agente clasificador", "@n8n/n8n-nodes-langchain.agent", [300, 300], {
            "promptType": "define", "text": "={{ $json.body.mensaje }}",
            "options": {"systemMessage": "Clasifica el lead hipotecario y usa las herramientas para crear el ticket."}}, version=2),
        node("Modelo Claude", "@n8n/n8n-nodes-langchain.lmChatAnthropic", [200, 520], {"model": {"__rl": True, "mode": "list", "value": "claude-sonnet-5-5"}, "options": {}}, version=1.3),
        node("Memoria", "@n8n/n8n-nodes-langchain.memoryBufferWindow", [340, 520], {}, version=1.3),
        node("Herramientas Nodaria (MCP)", "@n8n/n8n-nodes-langchain.mcpClientTool", [480, 520], {"endpointUrl": "http://127.0.0.1:4200/mcp", "include": "all"}, version=1.1),
        setnode("Guardar en CRM", [640, 300], {"resultado": "={{ $json.output }}"}),
    ],
    "connections": c,
    "settings": {"executionOrder": "v1"},
})

# 4. Everest: workflow que expone herramientas por MCP
c = {}
ai(c, "Calculadora", "Servidor MCP Everest", "ai_tool")
workflows.append({
    "name": "Everest · Herramientas MCP para agentes",
    "nodes": [
        node("Servidor MCP Everest", "@n8n/n8n-nodes-langchain.mcpTrigger", [0, 300], {"path": "everest-tools"}, version=2, webhookId="everest-tools"),
        node("Calculadora", "@n8n/n8n-nodes-langchain.toolCalculator", [0, 500], {}, version=1),
    ],
    "connections": c,
    "settings": {"executionOrder": "v1"},
})

for wf in workflows:
    created = call("POST", "/rest/workflows", {**wf, "active": False})["data"]
    try:
        call("POST", f"/rest/workflows/{created['id']}/activate", {"versionId": created.get("versionId")})
        state = "activo"
    except SystemExit as e:
        state = f"no activado ({str(e)[:160]})"
    print(f"{created['id']}  {wf['name']}  → {state}")

if "--api-key-file" in sys.argv:
    # Clave con los permisos mínimos que necesita Connect IA (N8N_API_SCOPES).
    scopes = ["workflow:read", "workflow:list", "workflow:activate", "workflow:deactivate", "execution:read",
              "execution:list", "execution:retry", "execution:stop", "tag:list"]
    key = call("POST", "/rest/api-keys", {"label": "Nodaria Connect IA", "expiresAt": None, "scopes": scopes})["data"]
    with open(sys.argv[sys.argv.index("--api-key-file") + 1], "w") as fh:
        fh.write(key.get("rawApiKey") or key["apiKey"])
