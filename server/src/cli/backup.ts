// npm run sauvegarde [-- dossier_destination]
import { loadConfig } from '../config.js';
import { runBackup } from '../backup.js';

try {
  const out = await runBackup(loadConfig(), process.argv[2]);
  console.log(`Sauvegarde créée : ${out}`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
