import { networkInterfaces } from 'node:os';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import { buildApp } from './app.js';
import { purgeExpiredSessions } from './auth.js';
import { runConnector, type Fetcher } from './tenderwatch.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
await migrate(db, (m) => console.log(m));
const app = await buildApp(db, cfg);
setInterval(() => purgeExpiredSessions(db).catch(() => {}), 60 * 60 * 1000).unref();
// Veille automatique : BOAMP toutes les 6 heures (1re exécution 2 min après le démarrage) si le connecteur est activé
const watchTick = async () => {
  try {
    const c = (await db.query(`SELECT enabled FROM connector WHERE code='boamp'`)).rows[0];
    if (c?.enabled) await runConnector(db, 'boamp', globalThis.fetch as unknown as Fetcher);
  } catch (e) { app.log.warn({ err: e }, 'Veille BOAMP : échec'); }
};
setTimeout(watchTick, 2 * 60 * 1000).unref();
setInterval(watchTick, 6 * 60 * 60 * 1000).unref();
await app.listen({ port: cfg.PORT, host: cfg.HOST });
const lan = cfg.HOST === '0.0.0.0'
  ? Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i!.address}:${cfg.PORT}`)
  : [];
console.log(`\n  NIVARD BTP Gestion est démarré.\n  Sur ce PC : http://localhost:${cfg.PORT}`);
if (lan.length) console.log(`  Depuis une tablette/un téléphone du même réseau : ${lan.join('  ou  ')}`);
console.log('  Laissez cette fenêtre ouverte. Fermez-la (ou Ctrl+C) pour arrêter le logiciel.\n');
const stop = async () => { await app.close(); await db.end(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
