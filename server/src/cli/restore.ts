// npm run restauration -- chemin\vers\nivard-sauvegarde-....tar [--oui]
// ATTENTION : remplace toute la base et le dossier de fichiers. Arrêtez le logiciel avant.
import { createInterface } from 'node:readline/promises';
import { loadConfig } from '../config.js';
import { runRestore } from '../backup.js';

const [archive, flag] = process.argv.slice(2);
if (!archive) { console.error('Usage : npm run restauration -- fichier.tar'); process.exit(1); }
if (flag !== '--oui') {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(`Toutes les données actuelles seront remplacées par ${archive}.\nTapez RESTAURER pour confirmer : `);
  rl.close();
  if (a.trim() !== 'RESTAURER') { console.log('Annulé.'); process.exit(1); }
}
try {
  await runRestore(loadConfig(), archive);
  console.log('Restauration terminée. Vous pouvez relancer le logiciel.');
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
