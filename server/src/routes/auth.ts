import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { login, logout, hashPassword, validatePasswordPolicy, revokeAllSessions } from '../auth.js';
import { verify } from '@node-rs/argon2';
import { audit } from '../audit.js';
import { SESSION_COOKIE, HttpError } from '../app.js';

// Limitation simple par IP (en plus du verrouillage par compte)
const ipHits = new Map<string, { n: number; reset: number }>();
const IP_MAX = 20, IP_WINDOW_MS = 15 * 60 * 1000;
// Seuls les échecs sont comptés : un utilisateur légitime n'est jamais bloqué.
function ipLimited(ip: string): boolean {
  const e = ipHits.get(ip);
  return !!e && e.reset > Date.now() && e.n >= IP_MAX;
}
function ipFailure(ip: string): void {
  const now = Date.now();
  const e = ipHits.get(ip);
  if (!e || e.reset < now) ipHits.set(ip, { n: 1, reset: now + IP_WINDOW_MS });
  else e.n++;
}
export function resetIpLimiter() { ipHits.clear(); }

const routes: FastifyPluginAsync = async (app) => {
  const { db, cfg } = app;

  app.post('/login', async (req, reply) => {
    const body = z.object({ email: z.string().email('E-mail invalide').max(200), password: z.string().min(1).max(200) }).parse(req.body);
    if (ipLimited(req.ip)) return reply.code(429).send({ error: 'Trop de tentatives. Réessayez dans 15 minutes.' });
    const res = await login(db, body.email, body.password, cfg.SESSION_TTL_HOURS, { ip: req.ip, ua: req.headers['user-agent'] });
    if (!res.ok) {
      ipFailure(req.ip);
      await audit(db, { action: 'auth.login_failed', details: { email: body.email, reason: res.reason }, ip: req.ip });
      const msg = res.reason === 'locked'
        ? 'Compte temporairement verrouillé après plusieurs échecs. Réessayez dans 15 minutes.'
        : 'Identifiants incorrects ou compte désactivé.';
      return reply.code(401).send({ error: msg });
    }
    reply.setCookie(SESSION_COOKIE, res.token, {
      httpOnly: true, sameSite: 'strict', secure: cfg.COOKIE_SECURE, path: '/', maxAge: cfg.SESSION_TTL_HOURS * 3600,
    });
    await audit(db, { userId: res.user.id, action: 'auth.login', ip: req.ip });
    return { user: res.user };
  });

  app.post('/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await logout(db, token);
    if (req.user) await audit(db, { userId: req.user.id, action: 'auth.logout', ip: req.ip });
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/me', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Connexion requise.' });
    return { user: req.user, permissions: [...req.perms].sort() };
  });

  app.post('/change-password', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Connexion requise.' });
    const body = z.object({ current: z.string().min(1).max(200), next: z.string().max(200) }).parse(req.body);
    const { rows } = await db.query('SELECT password_hash FROM app_user WHERE id=$1', [req.user.id]);
    if (!(await verify(rows[0].password_hash, body.current).catch(() => false))) throw new HttpError(400, 'Mot de passe actuel incorrect.');
    const policy = validatePasswordPolicy(body.next);
    if (policy) throw new HttpError(400, policy);
    if (body.next === body.current) throw new HttpError(400, 'Le nouveau mot de passe doit être différent.');
    await db.query('UPDATE app_user SET password_hash=$2, must_change_pwd=false, updated_at=now() WHERE id=$1', [req.user.id, await hashPassword(body.next)]);
    await revokeAllSessions(db, req.user.id, req.cookies[SESSION_COOKIE]);
    await audit(db, { userId: req.user.id, action: 'auth.password_changed', entity: 'user', entityId: req.user.id, ip: req.ip });
    return { ok: true };
  });
};
export default routes;
