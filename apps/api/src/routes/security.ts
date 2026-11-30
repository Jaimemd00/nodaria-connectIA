import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../auth.js';
import type { Deps } from '../deps.js';

export default async function securityRoutes(app: FastifyInstance, { shield, verifier }: Deps) {
  const auth = authenticate(verifier);

  app.get('/v1/policies', { preHandler: [auth, requireRole('editor')] }, (req) => shield.getPolicies(req.user.workspaceId));

  app.put('/v1/policies', { preHandler: [auth, requireRole('admin')] }, (req) => {
    const { rules } = z.object({ rules: z.array(z.record(z.string(), z.unknown())).max(500) }).parse(req.body);
    return shield.putPolicies(req.user.workspaceId, rules, req.user.id);
  });

  app.get('/v1/audit', { preHandler: [auth, requireRole('admin')] }, (req) => {
    const q = z.object({ limit: z.coerce.number().min(1).max(500).default(100), before: z.coerce.number().optional() }).parse(req.query);
    return shield.listAudit(req.user.workspaceId, q.limit, q.before);
  });

  app.get('/v1/audit/verify', { preHandler: [auth, requireRole('admin')] }, () => shield.verifyAudit());
}
