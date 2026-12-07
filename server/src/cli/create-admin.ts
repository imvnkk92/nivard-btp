// Usage : npm run create-admin -- email@domaine.fr "Nom Prénom"
// Le mot de passe est demandé de façon masquée (jamais passé en argument).
import { createInterface } from 'node:readline';
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { migrate } from '../migrate.js';
import { hashPassword, validatePasswordPolicy } from '../auth.js';
import { audit } from '../audit.js';

async function askHidden(q: string): Promise<string> {
  if (process.env.NIVARD_ADMIN_PASSWORD) return process.env.NIVARD_ADMIN_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const out = rl as unknown as { _writeToOutput: (s: string) => void };
  let asking = true;
  out._writeToOutput = (s: string) => { if (!asking || s.includes(q)) process.stdout.write(s); };
  return new Promise((res) => rl.question(q, (a) => { asking = false; rl.close(); process.stdout.write('\n'); res(a); }));
}

const [email, ...nameParts] = process.argv.slice(2);
if (!email || !nameParts.length) { console.error('Usage : npm run create-admin -- email "Nom Prénom"'); process.exit(1); }
const pwd = await askHidden('Mot de passe administrateur : ');
const err = validatePasswordPolicy(pwd);
if (err) { console.error(err); process.exit(1); }
const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
await migrate(db);
const { rows } = await db.query(
  `INSERT INTO app_user(email, full_name, role, password_hash) VALUES ($1,$2,'admin',$3)
   ON CONFLICT (lower(email)) DO UPDATE SET role='admin', password_hash=EXCLUDED.password_hash, is_active=true, locked_until=NULL, failed_logins=0
   RETURNING id`,
  [email, nameParts.join(' '), await hashPassword(pwd)],
);
await audit(db, { userId: rows[0].id, action: 'user.create_admin_cli', entity: 'user', entityId: rows[0].id });
console.log(`Administrateur ${email} prêt.`);
await db.end();
