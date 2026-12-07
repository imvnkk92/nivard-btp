/**
 * Installation locale guidée (Windows / Linux / macOS) : npm run installation
 * 1. se connecte à PostgreSQL avec le compte « postgres » ;
 * 2. crée l'utilisateur « nivard » (mot de passe aléatoire) et la base ;
 * 3. écrit le fichier .env ;
 * 4. crée les tables et le compte administrateur du logiciel.
 * Les réponses peuvent être fournies par variables d'environnement (NIVARD_*) pour une installation automatique.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import pg from 'pg';
import { ask, askHidden } from './prompt.js';
import { createPool } from '../db.js';
import { migrate } from '../migrate.js';
import { hashPassword, validatePasswordPolicy } from '../auth.js';
import { audit } from '../audit.js';

const env = process.env;
const envFile = env.NIVARD_ENV_FILE ?? '.env';
const pgHost = env.NIVARD_PG_HOST ?? '127.0.0.1';
const pgPort = env.NIVARD_PG_PORT ?? '5432';
const dbName = env.NIVARD_DB_NAME ?? 'nivard';
const dbUser = env.NIVARD_DB_USER ?? 'nivard';

function fail(msg: string): never { console.error(`\n✖ ${msg}`); process.exit(1); }
const ident = (s: string) => { if (!/^[a-z_][a-z0-9_]{0,40}$/.test(s)) fail(`Nom invalide : ${s}`); return `"${s}"`; };

console.log('\n=== Installation de NIVARD BTP Gestion ===\n');
if (existsSync(envFile) && env.NIVARD_FORCE !== '1') {
  const a = await ask(`Un fichier ${envFile} existe déjà (logiciel déjà installé ?). Le remplacer ? (oui/non)`, 'non');
  if (a.toLowerCase() !== 'oui') fail('Installation annulée, rien n\'a été modifié.');
}

// 1. Connexion administrateur PostgreSQL
const superPass = env.NIVARD_PG_SUPERPASS ?? await askHidden('Mot de passe du compte « postgres » (choisi à l\'installation de PostgreSQL) : ');
const su = new pg.Client({ host: pgHost, port: Number(pgPort), user: env.NIVARD_PG_SUPERUSER ?? 'postgres', password: superPass, database: 'postgres' });
try { await su.connect(); } catch (e) {
  fail(`Connexion à PostgreSQL impossible (${(e as Error).message}).\n  Vérifiez que PostgreSQL est installé et démarré, et le mot de passe « postgres ».`);
}

// 2. Utilisateur et base dédiés (le logiciel n'utilise jamais le compte postgres)
const appPass = randomBytes(24).toString('base64url');
const roleExists = (await su.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [dbUser])).rowCount;
// Mot de passe aléatoire base64url : pas de caractère spécial à échapper
await su.query(`${roleExists ? 'ALTER' : 'CREATE'} ROLE ${ident(dbUser)} LOGIN PASSWORD '${appPass}'`);
if (!(await su.query('SELECT 1 FROM pg_database WHERE datname=$1', [dbName])).rowCount) {
  await su.query(`CREATE DATABASE ${ident(dbName)} OWNER ${ident(dbUser)} ENCODING 'UTF8' TEMPLATE template0`);
  console.log(`✔ Base « ${dbName} » créée`);
} else {
  console.log(`✔ Base « ${dbName} » déjà présente : elle est conservée`);
}
await su.end();
const dbUrl = `postgres://${dbUser}:${appPass}@${pgHost}:${pgPort}/${dbName}`;

// 3. Fichier .env (lisible par l'utilisateur Windows courant uniquement)
await writeFile(envFile, [
  '# NIVARD BTP Gestion — configuration générée par « npm run installation »',
  '# Ce fichier contient le mot de passe de la base : ne pas le partager.',
  'NODE_ENV=production',
  'PORT=3000',
  '# 127.0.0.1 = accessible uniquement depuis ce PC. Mettre 0.0.0.0 pour les tablettes/téléphones du même Wi-Fi.',
  'HOST=127.0.0.1',
  `DATABASE_URL=${dbUrl}`,
  'STORAGE_DIR=./storage',
  'BACKUP_DIR=./sauvegardes',
  'SESSION_TTL_HOURS=12',
  '# Usage local sans HTTPS',
  'COOKIE_SECURE=false',
  'ALLOW_HTTP=true',
  'MAX_UPLOAD_MB=25',
  '# Dossier de pg_dump.exe si non détecté automatiquement, ex. C:\\Program Files\\PostgreSQL\\16\\bin',
  'PG_BIN_DIR=',
  '# Clé de chiffrement des identifiants de connecteurs (générée, ne pas modifier, ne pas partager)',
  `CONNECTOR_KEY=${randomBytes(32).toString('base64url')}`,
  '',
].join('\n'), { mode: 0o600 });
console.log(`✔ Configuration écrite dans ${envFile}`);

// 4. Tables + administrateur
const db = createPool(dbUrl);
const applied = await migrate(db);
console.log(`✔ Tables à jour (${applied.length} migration(s) appliquée(s))`);

const email = env.NIVARD_ADMIN_EMAIL ?? await ask('E-mail de l\'administrateur du logiciel');
const name = env.NIVARD_ADMIN_NAME ?? await ask('Nom et prénom');
let pwd = env.NIVARD_ADMIN_PASSWORD ?? '';
for (;;) {
  if (!pwd) {
    pwd = await askHidden('Mot de passe (12 caractères min., 3 types parmi minuscules/majuscules/chiffres/symboles) : ');
    if (pwd !== await askHidden('Confirmez le mot de passe : ')) { console.log('Les mots de passe diffèrent.'); pwd = ''; continue; }
  }
  const err = validatePasswordPolicy(pwd);
  if (!err) break;
  if (env.NIVARD_ADMIN_PASSWORD) fail(err);
  console.log(err); pwd = '';
}
if (!/^\S+@\S+\.\S+$/.test(email) || name.length < 2) fail('E-mail ou nom invalide.');
const { rows } = await db.query(
  `INSERT INTO app_user(email, full_name, role, password_hash) VALUES ($1,$2,'admin',$3)
   ON CONFLICT (lower(email)) DO UPDATE SET role='admin', password_hash=EXCLUDED.password_hash, is_active=true, locked_until=NULL, failed_logins=0
   RETURNING id`,
  [email, name, await hashPassword(pwd)],
);
await audit(db, { userId: rows[0].id, action: 'user.create_admin_cli', entity: 'user', entityId: rows[0].id });
await db.end();

console.log(`\n✔ Installation terminée.\n  Lancez le logiciel avec « Demarrer-NIVARD.bat » (ou npm start),\n  puis ouvrez http://localhost:3000 et connectez-vous avec ${email}.\n`);
