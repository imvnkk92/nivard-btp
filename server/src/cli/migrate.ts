import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../config.js';
import { createPool } from '../db.js';
import { migrate } from '../migrate.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
const done = await migrate(db, (m) => console.log(m));
console.log(done.length ? `${done.length} migration(s) appliquée(s).` : 'Base à jour.');
await db.end();

// Mise à jour depuis une version antérieure : clé de chiffrement des identifiants de connecteurs
if (existsSync('.env') && !/^CONNECTOR_KEY=.{32,}/m.test(readFileSync('.env', 'utf8'))) {
  appendFileSync('.env', `\n# Clé de chiffrement des identifiants de connecteurs (ne pas modifier après usage, ne pas partager)\nCONNECTOR_KEY=${randomBytes(32).toString('base64url')}\n`);
  console.log('✔ Clé CONNECTOR_KEY ajoutée au fichier .env');
}
