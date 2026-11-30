import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SECRET_NAME } from '@nodaria/connect-shared';
import { authenticate, requireRole } from '../auth.js';
import { withWorkspace } from '../db.js';
import type { Deps } from '../deps.js';

const Create = z.object({ name: z.string().regex(SECRET_NAME, 'Solo letras, números, _ . -'), value: z.string().min(1).max(16384) });

export default async function secretRoutes(app: FastifyInstance, { db, shield, verifier }: Deps) {
  const auth = authenticate(verifier);

  // Nunca se devuelve el valor: ni cifrado ni en claro.
  app.get('/v1/secrets', { preHandler: [auth, requireRole('editor')] }, (req) =>
    withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query('SELECT id, name, created_at, updated_at, last_used_at FROM secrets ORDER BY name');
      return { secrets: rows };
    }),
  );

  app.post('/v1/secrets', { preHandler: [auth, requireRole('admin')] }, async (req) => {
    const body = Create.parse(req.body);
    const { ciphertext } = await shield.encrypt(req.user.workspaceId, body.name, body.value, req.user.id);
    return withWorkspace(db, req.user.workspaceId, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO secrets (workspace_id, name, ciphertext, created_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (workspace_id, name) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = now()
         RETURNING id, name, created_at, updated_at`,
        [req.user.workspaceId, body.name, ciphertext, req.user.id],
      );
      return rows[0];
    });
  });

  app.delete('/v1/secrets/:id', { preHandler: [auth, requireRole('admin')] }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = await withWorkspace(db, req.user.workspaceId, async (tx) =>
      (await tx.query<{ name: string }>('DELETE FROM secrets WHERE id = $1 RETURNING name', [id])).rows[0],
    );
    if (!row) return reply.code(404).send({ error: 'No existe' });
    await shield.audit(req.user.workspaceId, req.user.id, 'secret.deleted', `secret:${row.name}`);
    return { ok: true };
  });
}
