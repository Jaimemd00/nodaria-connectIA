import type { FastifyInstance } from 'fastify';
import type { Deps } from '../deps.js';

/**
 * WebSocket de eventos en vivo: /v1/live
 * El navegador no puede poner cabeceras en un WebSocket, así que el token viaja como
 * primer mensaje ({"type":"auth","token":"..."}) y no en la URL (no queda en logs).
 */
export default async function liveRoutes(app: FastifyInstance, { verifier, bus }: Deps) {
  app.get('/v1/live', { websocket: true }, (socket) => {
    let unsubscribe: (() => void) | null = null;
    const authTimer = setTimeout(() => socket.close(4401, 'auth timeout'), 5000);
    const ping = setInterval(() => socket.readyState === socket.OPEN && socket.ping(), 25_000);

    socket.on('message', async (raw) => {
      if (unsubscribe) return; // tras autenticar, el canal es solo de bajada
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; token?: string };
        if (msg.type !== 'auth' || !msg.token) throw new Error('auth');
        const user = await verifier.verify(msg.token);
        clearTimeout(authTimer);
        unsubscribe = bus.subscribe(user.workspaceId, (event) => {
          if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
        });
        socket.send(JSON.stringify({ type: 'hello', workspaceId: user.workspaceId }));
      } catch {
        socket.close(4401, 'unauthorized');
      }
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      clearInterval(ping);
      unsubscribe?.();
    });
  });
}
