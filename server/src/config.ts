import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL manquant'),
  TEST_DATABASE_URL: z.string().optional(),
  STORAGE_DIR: z.string().default('./storage'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(25),
  // Usage local sans HTTPS (PC du bureau / réseau interne) : doit être demandé explicitement
  ALLOW_HTTP: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  // Dossier des outils PostgreSQL (pg_dump, pg_restore) si absents du PATH (Windows)
  PG_BIN_DIR: z.string().default(''),
  BACKUP_DIR: z.string().default('./sauvegardes'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(overrides: Partial<Record<string, string>> = {}): Config {
  const parsed = schema.safeParse({ ...process.env, ...overrides });
  if (!parsed.success) {
    throw new Error('Configuration invalide : ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === 'production' && !cfg.COOKIE_SECURE && !cfg.ALLOW_HTTP) {
    throw new Error('En production, activez HTTPS (COOKIE_SECURE=true) ou, pour un usage local uniquement, ALLOW_HTTP=true.');
  }
  return cfg;
}
