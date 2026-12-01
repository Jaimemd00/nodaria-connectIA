/**
 * Widget del Agente Connect para la web del cliente. Se instala con una línea:
 *   <script src="https://connect.nodariatech.es/v1/agent/widget.js" data-key="pk_…" async></script>
 * Vive dentro de un Shadow DOM (no choca con los estilos de la tienda), funciona en el móvil,
 * se maneja con teclado y siempre dice que es un asistente virtual.
 */
export const WIDGET_JS = String.raw`(() => {
  const me = document.currentScript || document.querySelector('script[data-key][src*="/v1/agent/widget.js"]');
  if (!me || window.__connectAgent) return;
  window.__connectAgent = true;
  const KEY = me.getAttribute('data-key');
  const API = new URL(me.src).origin;
  const STORE = 'connect-agent:' + KEY;
  let state = {};
  try { state = JSON.parse(sessionStorage.getItem(STORE) || '{}'); } catch (e) {}
  const save = () => { try { sessionStorage.setItem(STORE, JSON.stringify(state)); } catch (e) {} };

  fetch(API + '/v1/agent/' + KEY + '/config').then(r => r.ok ? r.json() : null).then(cfg => { if (cfg) mount(cfg); }).catch(() => {});

  function mount(cfg) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;z-index:2147483000;right:16px;bottom:16px';
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const c = cfg.color || '#2c47e8';
    root.innerHTML = '<style>' +
      ':host{all:initial;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#16213a}' +
      '*{box-sizing:border-box}' +
      '.fab{width:58px;height:58px;border-radius:50%;border:0;background:' + c + ';color:#fff;cursor:pointer;box-shadow:0 6px 20px rgba(22,33,58,.25);display:grid;place-items:center}' +
      '.fab:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #16213a;outline-offset:2px}' +
      '.panel{position:absolute;right:0;bottom:72px;width:min(370px,calc(100vw - 32px));height:min(560px,calc(100vh - 120px));background:#fff;border:1px solid #d6dce5;border-radius:16px;box-shadow:0 18px 50px rgba(22,33,58,.22);display:none;flex-direction:column;overflow:hidden}' +
      '.panel.open{display:flex}' +
      'header{padding:14px 16px;background:' + c + ';color:#fff}' +
      'header b{display:block;font-size:16px}header small{opacity:.9;font-size:12.5px}' +
      '.close{float:right;background:transparent;border:0;color:#fff;font-size:22px;line-height:1;cursor:pointer;padding:2px 6px}' +
      '.log{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px;background:#f3f5f8}' +
      '.m{max-width:85%;padding:9px 12px;border-radius:14px;white-space:pre-wrap;word-wrap:break-word}' +
      '.agent,.system,.owner{background:#fff;border:1px solid #e3e7ee;align-self:flex-start;border-bottom-left-radius:4px}' +
      '.system{background:#eef8f1;border-color:#cbe8d5}.owner{border-color:' + c + '}' +
      '.owner::before{content:"Tienda · ";font-weight:600}' +
      '.visitor{background:' + c + ';color:#fff;align-self:flex-end;border-bottom-right-radius:4px}' +
      '.cards{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;align-self:stretch}' +
      '.card{flex:0 0 150px;background:#fff;border:1px solid #e3e7ee;border-radius:12px;padding:8px;color:inherit;text-decoration:none;font-size:13px}' +
      '.card img{width:100%;height:110px;object-fit:cover;border-radius:8px;background:#eee}.card b{display:block;margin-top:4px}' +
      '.typing{color:#7a849b;font-size:13px;padding:0 4px}' +
      'form{display:flex;gap:8px;padding:10px;border-top:1px solid #e3e7ee;background:#fff}' +
      'input{flex:1;min-width:0;height:42px;border:1px solid #d6dce5;border-radius:10px;padding:0 12px;font:inherit}' +
      'form button{height:42px;border:0;border-radius:10px;background:' + c + ';color:#fff;padding:0 14px;font:inherit;font-weight:600;cursor:pointer}' +
      '.legal{font-size:11.5px;color:#7a849b;padding:0 12px 10px;background:#fff}' +
      '@media (max-width:480px){.panel{position:fixed;inset:auto 8px 84px 8px;width:auto;height:calc(100vh - 110px)}}' +
      '@media (prefers-reduced-motion:no-preference){.panel.open{animation:in .18s ease-out}@keyframes in{from{opacity:0;transform:translateY(8px)}}}' +
      '</style>' +
      '<div class="panel" role="dialog" aria-label="Chat con ' + esc(cfg.client) + '">' +
      '<header><button class="close" aria-label="Cerrar chat">×</button><b>' + esc(cfg.name) + '</b><small>Asistente virtual' + (cfg.ai ? ' con IA' : '') + ' de ' + esc(cfg.client) + '</small></header>' +
      '<div class="log" aria-live="polite"></div>' +
      '<form><label style="position:absolute;left:-9999px" for="q">Escribe tu pregunta</label><input id="q" autocomplete="off" maxlength="600" placeholder="Pregunta por tallas, envíos, pedidos…"><button type="submit">Enviar</button></form>' +
      '<div class="legal">' + (cfg.ai ? 'Respondo con IA y puedo equivocarme.' : 'Soy un asistente automático.') + ' Si lo pides, te atiende una persona.</div>' +
      '</div>' +
      '<button class="fab" aria-label="Abrir chat de ' + esc(cfg.client) + '" aria-expanded="false"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg></button>';
    const panel = root.querySelector('.panel'), log = root.querySelector('.log'), fab = root.querySelector('.fab'), form = root.querySelector('form'), input = root.querySelector('input');
    let timer = null, lastId = state.lastId || 0, busy = false;
    function esc(s) { return String(s || '').replace(/[&<>"']/g, ch => '&#' + ch.charCodeAt(0) + ';'); }
    function add(role, text) { const d = document.createElement('div'); d.className = 'm ' + role; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; }
    function cards(list) {
      if (!list || !list.length) return;
      const w = document.createElement('div'); w.className = 'cards';
      list.forEach(p => {
        const a = document.createElement(p.url ? 'a' : 'div'); a.className = 'card';
        if (p.url) { a.href = p.url; a.target = '_top'; }
        if (p.image) { const i = document.createElement('img'); i.src = p.image; i.alt = ''; i.loading = 'lazy'; a.appendChild(i); }
        const b = document.createElement('b'); b.textContent = p.name; a.appendChild(b);
        const s = document.createElement('span'); s.textContent = (p.price != null ? p.price.toFixed(2).replace('.', ',') + ' €' : '') + (p.available ? '' : ' · agotado'); a.appendChild(s);
        w.appendChild(a);
      });
      log.appendChild(w); log.scrollTop = log.scrollHeight;
    }
    function toggle(open) {
      panel.classList.toggle('open', open); fab.setAttribute('aria-expanded', String(open));
      if (open) { if (!log.children.length) { (state.history || [{ role: 'agent', text: cfg.greeting }]).forEach(h => add(h.role, h.text)); } input.focus(); poll(); }
      else if (timer) { clearInterval(timer); timer = null; }
    }
    function remember(role, text) { state.history = (state.history || [{ role: 'agent', text: cfg.greeting }]).concat([{ role, text }]).slice(-30); save(); }
    function poll() {
      if (timer || !state.c) return;
      timer = setInterval(() => {
        fetch(API + '/v1/agent/' + KEY + '/messages?c=' + state.c + '&t=' + encodeURIComponent(state.t) + '&after=' + lastId)
          .then(r => r.ok ? r.json() : { messages: [] })
          .then(j => (j.messages || []).forEach(m => { lastId = Math.max(lastId, m.id); state.lastId = lastId; if (m.role !== 'agent' || !busy) { add(m.role, m.content); remember(m.role, m.content); } }))
          .catch(() => {});
      }, 4000);
    }
    fab.addEventListener('click', () => toggle(!panel.classList.contains('open')));
    root.querySelector('.close').addEventListener('click', () => { toggle(false); fab.focus(); });
    panel.addEventListener('keydown', e => { if (e.key === 'Escape') { toggle(false); fab.focus(); } });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const text = input.value.trim(); if (!text || busy) return;
      input.value = ''; add('visitor', text); remember('visitor', text); busy = true;
      const t = document.createElement('div'); t.className = 'typing'; t.textContent = 'Escribiendo…'; log.appendChild(t);
      fetch(API + '/v1/agent/' + KEY + '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: text, conversationId: state.c, token: state.t, page: location.pathname }) })
        .then(r => r.json().then(j => ({ ok: r.ok, j })))
        .then(({ ok, j }) => {
          t.remove();
          if (!ok) { add('system', j.error || 'Ahora mismo no puedo responder. Inténtalo en un momento.'); return; }
          if (j.token) { state.c = j.conversationId; state.t = j.token; }
          lastId = Math.max(lastId, j.lastId || 0); state.lastId = lastId;
          add('agent', j.reply); remember('agent', j.reply); cards(j.products); save(); poll();
        })
        .catch(() => { t.remove(); add('system', 'Sin conexión. Inténtalo de nuevo.'); })
        .finally(() => { busy = false; });
    });
  }
})();`;
