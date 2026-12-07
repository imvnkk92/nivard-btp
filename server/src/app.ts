import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { userFromToken, type SessionUser } from './auth.js';
import { permissionsForRole, type Permission } from './permissions.js';
import { UploadError } from './files.js';
import authRoutes from './routes/auth.js';
import settingsRoutes from './routes/settings.js';
import usersRoutes from './routes/users.js';
import auditRoutes from './routes/audit.js';
import refsRoutes from './routes/refs.js';
import clientsRoutes from './routes/clients.js';
import pricesRoutes from './routes/prices.js';
import suppliersRoutes from './routes/suppliers.js';
import quotesRoutes from './routes/quotes.js';
import sitesRoutes from './routes/sites.js';
import timesheetsRoutes, { employeesRoutes } from './routes/timesheets.js';
import invoicesRoutes, { statementsRoutes } from './routes/invoices.js';
import purchasesRoutes from './routes/purchases.js';
import accountingRoutes from './routes/accounting.js';
import dpgfRoutes from './routes/dpgf.js';
import tendersRoutes from './routes/tenders.js';
import { watchRoutes } from './routes/watch.js';
import comparatorRoutes from './routes/comparator.js';
import documentsRoutes from './routes/documents.js';
import dashboardRoutes from './routes/dashboard.js';
import type { Fetcher } from './tenderwatch.js';

export const SESSION_COOKIE = 'nivard_sid';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    cfg: Config;
    requirePerm: (...perms: Permission[]) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    user: SessionUser | null;
    perms: Set<string>;
  }
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function buildApp(db: Db, cfg: Config, opts: { fetcher?: Fetcher } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: cfg.NODE_ENV === 'test' ? false : {
      level: cfg.NODE_ENV === 'production' ? 'warn' : 'info',
      // Ne jamais journaliser cookies ni corps de requête (données sensibles)
      redact: ['req.headers.cookie', 'req.headers.authorization'],
    },
    trustProxy: cfg.NODE_ENV === 'production',
    bodyLimit: 2 * 1024 * 1024,
  });
  app.decorate('db', db);
  app.decorate('cfg', cfg);
  app.decorateRequest('user', null);
  app.decorateRequest('perms', null as unknown as Set<string>);

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: cfg.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 10 } });

  // En-têtes de sécurité
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(self), geolocation=()');
    reply.header('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'");
    if (cfg.COOKIE_SECURE) reply.header('Strict-Transport-Security', 'max-age=31536000');
  });

  // Identification + protection CSRF (cookie SameSite=Strict + en-tête obligatoire)
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-nivard-csrf'] !== '1') {
      return reply.code(403).send({ error: 'Requête refusée (protection CSRF).' });
    }
    req.user = await userFromToken(db, req.cookies[SESSION_COOKIE]);
    req.perms = req.user ? await permissionsForRole(db, req.user.role) : new Set();
  });

  app.decorate('requirePerm', (...perms: Permission[]) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.user) return reply.code(401).send({ error: 'Connexion requise.' });
    if (req.user.must_change_pwd && !req.url.startsWith('/api/auth/')) {
      return reply.code(403).send({ error: 'Vous devez changer votre mot de passe.', code: 'MUST_CHANGE_PASSWORD' });
    }
    const missing = perms.filter((p) => !req.perms.has(p));
    if (missing.length) return reply.code(403).send({ error: 'Accès refusé : droits insuffisants.' });
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: 'Données invalides.',
        fields: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      });
    }
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof UploadError) return reply.code(400).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
    if (cfg.NODE_ENV === 'test' && process.env.DEBUG_ERRORS) console.error(err);
    // Erreur interne : détail journalisé côté serveur, message neutre côté client
    req.log.error({ err }, 'Erreur interne');
    return reply.code(500).send({ error: 'Erreur interne du serveur. Réessayez ou contactez l\'administrateur.' });
  });

  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { status: 'ok' };
  });

  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(settingsRoutes, { prefix: '/api/settings' });
  await app.register(usersRoutes, { prefix: '/api/users' });
  await app.register(auditRoutes, { prefix: '/api/audit' });
  await app.register(refsRoutes, { prefix: '/api/refs' });
  await app.register(clientsRoutes, { prefix: '/api/clients' });
  await app.register(pricesRoutes, { prefix: '/api/prices' });
  await app.register(suppliersRoutes, { prefix: '/api/suppliers' });
  await app.register(quotesRoutes, { prefix: '/api/quotes' });
  await app.register(sitesRoutes, { prefix: '/api/sites' });
  await app.register(employeesRoutes, { prefix: '/api/employees' });
  await app.register(timesheetsRoutes, { prefix: '/api/timesheets' });
  await app.register(invoicesRoutes, { prefix: '/api/invoices' });
  await app.register(statementsRoutes, { prefix: '/api/statements' });
  await app.register(purchasesRoutes, { prefix: '/api/purchases' });
  await app.register(accountingRoutes, { prefix: '/api/accounting' });
  await app.register(dpgfRoutes, { prefix: '/api/dpgf' });
  await app.register(tendersRoutes, { prefix: '/api/tenders' });
  await app.register(watchRoutes(opts.fetcher ?? (globalThis.fetch as unknown as Fetcher)), { prefix: '/api/watch' });
  await app.register(comparatorRoutes, { prefix: '/api/comparator' });
  await app.register(documentsRoutes, { prefix: '/api/docs' });
  await app.register(dashboardRoutes, { prefix: '/api/dashboard' });

  // Interface web compilée (npm run build)
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/web');
  if (existsSync(webDist)) {
    // wildcard : les fichiers sont lus à la demande (une recompilation est servie sans redémarrage)
    await app.register(fastifyStatic, { root: webDist, wildcard: true });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/assets/')) return reply.code(404).send({ error: 'Ressource introuvable.' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}
