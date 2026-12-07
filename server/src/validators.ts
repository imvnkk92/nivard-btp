/** Contrôles de format des identifiants français / bancaires. */

/** SIREN (9) ou SIRET (14) : clé de Luhn. Cas particulier La Poste (SIREN 356000000). */
export function isValidSiret(raw: string): boolean {
  const s = raw.replace(/\s/g, '');
  if (!/^\d{9}$|^\d{14}$/.test(s)) return false;
  if (s.startsWith('356000000') && s.length === 14) {
    return s.split('').reduce((a, c) => a + Number(c), 0) % 5 === 0;
  }
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    let d = Number(s[s.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** IBAN : contrôle modulo 97 (ISO 13616). */
export function isValidIban(raw: string): boolean {
  const s = raw.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  if (s.startsWith('FR') && s.length !== 27) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

/** N° TVA intracommunautaire français : FR + clé (2) + SIREN (9). */
export function isValidFrVat(raw: string): boolean {
  const s = raw.replace(/\s/g, '').toUpperCase();
  const m = /^FR(\d{2})(\d{9})$/.exec(s);
  if (!m) return false;
  const key = (12 + 3 * (Number(m[2]) % 97)) % 97;
  return key === Number(m[1]);
}

export function formatIban(raw: string): string {
  return raw.replace(/\s/g, '').toUpperCase().replace(/(.{4})/g, '$1 ').trim();
}
