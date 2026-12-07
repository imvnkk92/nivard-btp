import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db.js';
import type { Role } from './permissions.js';

// Paramètres argon2id (recommandations OWASP)
const ARGON = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

export function validatePasswordPolicy(pwd: string): string | null {
  if (pwd.length < 12) return 'Le mot de passe doit contenir au moins 12 caractères.';
  if (pwd.length > 200) return 'Mot de passe trop long.';
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pwd)).length;
  if (classes < 3) return 'Utilisez au moins 3 types parmi : minuscules, majuscules, chiffres, symboles.';
  return null;
}

export const hashPassword = (pwd: string) => hash(pwd, ARGON);

// Hash factice pour que la durée de réponse ne révèle pas si un e-mail existe
let dummyHash: string | null = null;

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface SessionUser {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  must_change_pwd: boolean;
}

export type LoginResult =
  | { ok: true; user: SessionUser; token: string }
  | { ok: false; reason: 'invalid' | 'locked' | 'inactive' };

export async function login(db: Db, email: string, password: string, ttlHours: number, meta: { ip?: string; ua?: string }): Promise<LoginResult> {
  const { rows } = await db.query(
    `SELECT id, email, full_name, role, password_hash, is_active, must_change_pwd, failed_logins, locked_until
       FROM app_user WHERE lower(email) = lower($1)`,
    [email.trim()],
  );
  const u = rows[0];
  if (!u) {
    dummyHash ??= await hashPassword('mot-de-passe-factice-Xy1!');
    await verify(dummyHash, password).catch(() => false);
    return { ok: false, reason: 'invalid' };
  }
  if (u.locked_until && new Date(u.locked_until) > new Date()) return { ok: false, reason: 'locked' };
  const good = await verify(u.password_hash, password).catch(() => false);
  if (!good) {
    const failed = u.failed_logins + 1;
    const lock = failed >= MAX_FAILED_LOGINS;
    await db.query(
      `UPDATE app_user SET failed_logins = $2, locked_until = CASE WHEN $3 THEN now() + ($4 || ' minutes')::interval ELSE locked_until END WHERE id = $1`,
      [u.id, lock ? 0 : failed, lock, String(LOCK_MINUTES)],
    );
    return { ok: false, reason: lock ? 'locked' : 'invalid' };
  }
  if (!u.is_active) return { ok: false, reason: 'inactive' };
  await db.query('UPDATE app_user SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]);
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO user_session(id_hash, user_id, expires_at, ip, user_agent) VALUES ($1,$2, now() + ($3 || ' hours')::interval, $4, $5)`,
    [sha256(token), u.id, String(ttlHours), meta.ip ?? null, (meta.ua ?? '').slice(0, 300)],
  );
  return { ok: true, token, user: { id: u.id, email: u.email, full_name: u.full_name, role: u.role, must_change_pwd: u.must_change_pwd } };
}

export async function userFromToken(db: Db, token: string | undefined): Promise<SessionUser | null> {
  if (!token || token.length > 100) return null;
  const { rows } = await db.query(
    `UPDATE user_session s SET last_seen_at = now()
       FROM app_user u
      WHERE s.id_hash = $1 AND s.user_id = u.id AND s.expires_at > now() AND u.is_active
      RETURNING u.id, u.email, u.full_name, u.role, u.must_change_pwd`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

export async function logout(db: Db, token: string): Promise<void> {
  await db.query('DELETE FROM user_session WHERE id_hash = $1', [sha256(token)]);
}

export async function revokeAllSessions(db: Db, userId: string, exceptToken?: string): Promise<void> {
  await db.query('DELETE FROM user_session WHERE user_id = $1 AND id_hash <> $2', [userId, exceptToken ? sha256(exceptToken) : '']);
}

export async function purgeExpiredSessions(db: Db): Promise<void> {
  await db.query('DELETE FROM user_session WHERE expires_at < now()');
}
