/** Chiffrement des identifiants de connecteurs (AES-256-GCM, clé dans la variable d'environnement CONNECTOR_KEY). */
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { HttpError } from './app.js';

function key(): Buffer {
  const k = process.env.CONNECTOR_KEY;
  if (!k || k.length < 32) throw new HttpError(400, 'Clé de chiffrement absente : ajoutez CONNECTOR_KEY (32 caractères minimum) dans le fichier .env pour enregistrer des identifiants.');
  return createHash('sha256').update(k).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function decryptSecret(blob: string): string {
  const [v, iv, tag, data] = blob.split(':');
  if (v !== 'v1') throw new Error('Format de secret inconnu');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
