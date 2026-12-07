/**
 * Sauvegarde / restauration multiplateforme (Windows, Linux, macOS).
 * Archive .tar contenant : base.dump (pg_dump format custom), fichiers.tar.gz
 * (dossier de stockage) et manifeste.json (empreintes SHA-256).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';
import type { Config } from './config.js';

const run = promisify(execFile);
const KEEP = 30;
const FILES = ['base.dump', 'fichiers.tar.gz'] as const;

/** Trouve pg_dump / pg_restore : PG_BIN_DIR, puis installation Windows standard, puis PATH. */
export function pgTool(cfg: Pick<Config, 'PG_BIN_DIR'>, name: 'pg_dump' | 'pg_restore'): string {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  if (cfg.PG_BIN_DIR) return path.join(cfg.PG_BIN_DIR, exe);
  if (process.platform === 'win32') {
    const root = 'C:\\Program Files\\PostgreSQL';
    if (existsSync(root)) {
      const versions = readdirSync(root).filter((v) => /^\d+$/.test(v)).sort((a, b) => Number(b) - Number(a));
      for (const v of versions) {
        const p = path.join(root, v, 'bin', exe);
        if (existsSync(p)) return p;
      }
    }
  }
  return name;
}

const sha256File = async (p: string) => createHash('sha256').update(await readFile(p)).digest('hex');

async function pgRun(cfg: Config, tool: 'pg_dump' | 'pg_restore', args: string[]) {
  try {
    await run(pgTool(cfg, tool), args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === 'ENOENT') throw new Error(`${tool} introuvable. Renseignez PG_BIN_DIR dans .env (ex. C:\\Program Files\\PostgreSQL\\16\\bin).`);
    // Le mot de passe éventuel de l'URL n'apparaît jamais dans le message
    throw new Error(`${tool} a échoué : ${(err.stderr ?? err.message).replace(/\/\/[^@\s]*@/g, '//***@').trim()}`);
  }
}

export async function runBackup(cfg: Config, destDir = cfg.BACKUP_DIR): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const work = await mkdtemp(path.join(os.tmpdir(), 'nivard-sauv-'));
  try {
    await pgRun(cfg, 'pg_dump', ['--format=custom', '--no-owner', `--dbname=${cfg.DATABASE_URL}`, `--file=${path.join(work, 'base.dump')}`]);
    const storage = path.resolve(cfg.STORAGE_DIR);
    await mkdir(storage, { recursive: true });
    await tar.c({ gzip: true, cwd: storage, file: path.join(work, 'fichiers.tar.gz'), portable: true }, ['.']);
    const manifest = {
      application: 'NIVARD BTP Gestion',
      created_at: new Date().toISOString(),
      sha256: Object.fromEntries(await Promise.all(FILES.map(async (f) => [f, await sha256File(path.join(work, f))]))),
    };
    await writeFile(path.join(work, 'manifeste.json'), JSON.stringify(manifest, null, 2));
    const d = new Date(), z = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; // heure locale
    const out = path.resolve(destDir, `nivard-sauvegarde-${stamp}.tar`);
    await tar.c({ cwd: work, file: out, portable: true }, [...FILES, 'manifeste.json']);
    // Rétention : on garde les KEEP plus récentes
    const all = (await readdir(destDir)).filter((f) => /^nivard-sauvegarde-.*\.tar$/.test(f)).sort().reverse();
    for (const old of all.slice(KEEP)) await unlink(path.join(destDir, old));
    return out;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function runRestore(cfg: Config, archive: string): Promise<void> {
  if (!(await stat(archive).catch(() => null))?.isFile()) throw new Error(`Archive introuvable : ${archive}`);
  const work = await mkdtemp(path.join(os.tmpdir(), 'nivard-rest-'));
  try {
    await tar.x({ file: archive, cwd: work, strict: true, filter: (p) => [...FILES, 'manifeste.json'].includes(p.replace(/^\.\//, '')) });
    const manifest = JSON.parse(await readFile(path.join(work, 'manifeste.json'), 'utf8'));
    for (const f of FILES) {
      if (manifest.sha256?.[f] !== (await sha256File(path.join(work, f)))) throw new Error(`Archive corrompue : empreinte invalide pour ${f}. Restauration annulée, rien n'a été modifié.`);
    }
    await pgRun(cfg, 'pg_restore', ['--clean', '--if-exists', '--no-owner', '--single-transaction', `--dbname=${cfg.DATABASE_URL}`, path.join(work, 'base.dump')]);
    const storage = path.resolve(cfg.STORAGE_DIR);
    await rm(storage, { recursive: true, force: true });
    await mkdir(storage, { recursive: true });
    await tar.x({ file: path.join(work, 'fichiers.tar.gz'), cwd: storage, strict: true });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
