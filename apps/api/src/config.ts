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

  // ---------- Pulso ----------
  /** Pide a Google PageSpeed la velocidad en móvil (gratis; con clave hay más cupo). */
  PULSO_PAGESPEED: z.stringbool().default(true),
  PAGESPEED_API_KEY: z.string().optional(),
  /** Clave de Google Safe Browsing (listas negras). Sin ella, esa comprobación se salta. */
  SAFE_BROWSING_API_KEY: z.string().optional(),
  /** Consulta la caducidad del dominio en el registro público (RDAP). */
  PULSO_RDAP: z.stringbool().default(true),
  /** Workspace que recibe los contactos del escáner gratuito (por defecto, el primero creado). */
  SCANNER_WORKSPACE_ID: z.string().uuid().optional(),
  /** Máximo de análisis gratuitos al día (en total) y por dirección IP. */
  SCANNER_DAILY_LIMIT: z.coerce.number().int().min(1).default(200),
  SCANNER_IP_LIMIT: z.coerce.number().int().min(1).default(5),

  // ---------- cobros (las claves STRIPE_SECRET_KEY y STRIPE_WEBHOOK_SECRET van en Secretos) ----------
  /** Solo se cambia en las pruebas automáticas. */
  STRIPE_BASE_URL: z.url().default('https://api.stripe.com'),

  // ---------- proveedores de IA (las claves van en Secretos, cifradas en Shield) ----------
  ANTHROPIC_BASE_URL: z.url().default('https://api.anthropic.com'),
  OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
  GEMINI_BASE_URL: z.url().default('https://generativelanguage.googleapis.com/v1beta'),
  PERPLEXITY_BASE_URL: z.url().default('https://api.perplexity.ai'),
  AI_MODEL_ANTHROPIC: z.string().optional(),
  AI_MODEL_OPENAI: z.string().optional(),
  AI_MODEL_GEMINI: z.string().optional(),
  AI_MODEL_PERPLEXITY: z.string().optional(),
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
