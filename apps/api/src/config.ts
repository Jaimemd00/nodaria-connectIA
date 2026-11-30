import { z } from 'zod';

const Env = z.object({
  API_PORT: z.coerce.number().default(4000),
  API_HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'Falta DATABASE_URL'),
  SHIELD_URL: z.string().url().default('http://localhost:4100'),
  SHIELD_SERVICE_TOKEN: z.string().min(32, 'SHIELD_SERVICE_TOKEN debe tener al menos 32 caracteres'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  /** Cada cuánto se leen las ejecuciones de cada n8n (ms). */
  N8N_SYNC_INTERVAL_MS: z.coerce.number().min(2000).default(5000),
  /** Cada cuánto se releen los workflows de cada n8n (ms). */
  N8N_WORKFLOWS_SYNC_MS: z.coerce.number().min(10000).default(60000),
  HEALTH_INTERVAL_MS: z.coerce.number().default(30000),
  LOG_LEVEL: z.string().default('info'),
  /** Si está definido, crear la cuenta propietaria (primer arranque) exige este código. Recomendado en servidores públicos. */
  SETUP_TOKEN: z.string().min(16).optional(),
  /** Dirección pública de Connect IA (enlaces de los avisos y de las señales). */
  PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  /** Permite vigilar direcciones de la red interna con los monitores (por defecto no, por seguridad). */
  ALLOW_PRIVATE_MONITORS: z.stringbool().default(false),
  /** Contacto que se presenta a los servicios de push (mailto: o https:). */
  VAPID_SUBJECT: z.string().default('mailto:nodariatech@gmail.com'),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuración no válida:\n${msg}`);
  }
  return parsed.data;
}
