import { z } from 'zod';

const Env = z.object({
  API_PORT: z.coerce.number().default(4000),
  API_HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'Falta DATABASE_URL'),
  SHIELD_URL: z.string().url().default('http://localhost:4100'),
  SHIELD_SERVICE_TOKEN: z.string().min(32, 'SHIELD_SERVICE_TOKEN debe tener al menos 32 caracteres'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-5'),
  /** Tiempo mínimo por paso para que la animación en vivo se aprecie (ms). 0 en producción si se quiere. */
  MIN_STEP_MS: z.coerce.number().default(350),
  HEALTH_INTERVAL_MS: z.coerce.number().default(30000),
  LOG_LEVEL: z.string().default('info'),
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
