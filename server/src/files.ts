import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.js';

/** Types autorisés, détectés par signature binaire (pas par l'extension). */
const SIGNATURES: { mime: string; ext: string; test: (b: Buffer) => boolean }[] = [
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  // xlsx/docx = conteneur ZIP ; le contrôle fin du contenu se fait à l'import (Lot 6)
  { mime: 'application/zip', ext: 'zip', test: (b) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 },
];

export const ALLOWED_BY_CATEGORY: Record<string, string[]> = {
  logo: ['image/png', 'image/jpeg'],
  piece_jointe: ['image/png', 'image/jpeg', 'application/pdf', 'application/zip'],
};

export class UploadError extends Error {}

export function detectMime(buf: Buffer): { mime: string; ext: string } | null {
  const s = SIGNATURES.find((s) => s.test(buf));
  return s ? { mime: s.mime, ext: s.ext } : null;
}

export async function storeFile(
  db: Db,
  storageDir: string,
  input: { buffer: Buffer; originalName: string; category: string; userId: string; maxBytes: number },
): Promise<{ id: string; mime: string }> {
  const { buffer, category } = input;
  if (buffer.length === 0) throw new UploadError('Fichier vide.');
  if (buffer.length > input.maxBytes) throw new UploadError('Fichier trop volumineux.');
  const det = detectMime(buffer);
  const allowed = ALLOWED_BY_CATEGORY[category];
  if (!allowed) throw new UploadError('Catégorie de fichier inconnue.');
  if (!det || !allowed.includes(det.mime)) throw new UploadError(`Type de fichier non autorisé. Acceptés : ${allowed.join(', ')}`);
  const key = `${randomUUID()}.${det.ext}`;
  const dir = path.resolve(storageDir, 'files');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, key), buffer, { flag: 'wx', mode: 0o640 });
  const safeName = input.originalName.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 150) || 'fichier';
  const sha = createHash('sha256').update(buffer).digest('hex');
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO stored_file(original_name, storage_key, mime_type, size_bytes, sha256, category, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [safeName, key, det.mime, buffer.length, sha, category, input.userId],
  );
  return { id: rows[0].id, mime: det.mime };
}

export async function readStoredFile(db: Db, storageDir: string, id: string) {
  const { rows } = await db.query('SELECT * FROM stored_file WHERE id = $1', [id]);
  const f = rows[0];
  if (!f) return null;
  // storage_key vient de la base et est généré par nous : pas de traversée possible
  const buffer = await readFile(path.join(path.resolve(storageDir, 'files'), path.basename(f.storage_key)));
  return { meta: f, buffer };
}
