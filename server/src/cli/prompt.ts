import { createInterface } from 'node:readline';

/** Question en clair (valeur par défaut entre crochets). */
export function ask(q: string, def = ''): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) => rl.question(def ? `${q} [${def}] : ` : `${q} : `, (a) => { rl.close(); res(a.trim() || def); }));
}

/** Question masquée (mot de passe). */
export function askHidden(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const out = rl as unknown as { _writeToOutput: (s: string) => void };
  let asking = true;
  out._writeToOutput = (s: string) => { if (!asking || s.includes(q)) process.stdout.write(s); };
  return new Promise((res) => rl.question(q, (a) => { asking = false; rl.close(); process.stdout.write('\n'); res(a); }));
}
