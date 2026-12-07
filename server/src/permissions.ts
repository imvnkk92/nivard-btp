import type { Db } from './db.js';

export const ROLES = ['admin', 'direction', 'administratif', 'conducteur', 'consultation'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrateur',
  direction: 'Direction',
  administratif: 'Administratif',
  conducteur: 'Conducteur de travaux',
  consultation: 'Consultation',
};

/**
 * Catalogue des permissions par fonctionnalité. Les lots suivants ajoutent
 * leurs permissions ici ; la synchronisation n'insère que les nouvelles, sans
 * écraser les réglages faits par l'administrateur.
 */
export const PERMISSIONS = {
  'settings.read': 'Voir les paramètres entreprise',
  'settings.write': 'Modifier les paramètres entreprise',
  'users.manage': 'Gérer les utilisateurs et les droits',
  'audit.read': 'Consulter le journal d\'audit',
  'backup.run': 'Lancer une sauvegarde',
  'clients.read': 'Voir les clients',
  'clients.write': 'Créer / modifier les clients',
  'prices.read': 'Voir la bibliothèque de prix',
  'prices.write': 'Modifier la bibliothèque de prix',
  'prices.cost.read': 'Voir les déboursés et marges',
  'quotes.read': 'Voir les devis',
  'quotes.write': 'Créer / modifier les devis',
  'quotes.validate': 'Envoyer / accepter / figer les devis',
  'sites.read': 'Voir les chantiers',
  'sites.write': 'Gérer les chantiers',
  'timesheets.write': 'Saisir des heures',
  'timesheets.validate': 'Valider les heures',
  'purchases.read': 'Voir les achats',
  'purchases.write': 'Gérer achats et fournisseurs',
  'invoices.read': 'Voir les factures',
  'invoices.write': 'Créer les factures (brouillon)',
  'invoices.validate': 'Valider / émettre les factures',
  'tenders.read': 'Voir les appels d\'offres',
  'tenders.write': 'Gérer les appels d\'offres',
  'dashboard.finance': 'Voir les indicateurs financiers',
} as const;
export type Permission = keyof typeof PERMISSIONS;
const ALL = Object.keys(PERMISSIONS) as Permission[];

export const DEFAULT_MATRIX: Record<Role, Permission[]> = {
  admin: ALL,
  direction: ALL.filter((p) => p !== 'users.manage' && p !== 'backup.run'),
  administratif: [
    'settings.read', 'clients.read', 'clients.write', 'prices.read', 'prices.write', 'prices.cost.read',
    'quotes.read', 'quotes.write', 'quotes.validate', 'sites.read', 'purchases.read', 'purchases.write',
    'invoices.read', 'invoices.write', 'tenders.read', 'tenders.write', 'timesheets.write',
  ],
  conducteur: [
    'clients.read', 'prices.read', 'quotes.read', 'sites.read', 'sites.write',
    'timesheets.write', 'timesheets.validate', 'purchases.read', 'tenders.read',
  ],
  consultation: ['clients.read', 'prices.read', 'quotes.read', 'sites.read', 'invoices.read', 'tenders.read'],
};

/** Insère les permissions par défaut d'une permission jamais vue (idempotent). */
export async function syncDefaultPermissions(db: Db): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS permission_known (permission text PRIMARY KEY)`);
  const { rows } = await db.query<{ permission: string }>('SELECT permission FROM permission_known');
  const known = new Set(rows.map((r) => r.permission));
  for (const perm of ALL) {
    if (known.has(perm)) continue;
    for (const role of ROLES) {
      if (DEFAULT_MATRIX[role].includes(perm)) {
        await db.query('INSERT INTO role_permission(role, permission) VALUES ($1,$2) ON CONFLICT DO NOTHING', [role, perm]);
      }
    }
    await db.query('INSERT INTO permission_known(permission) VALUES ($1)', [perm]);
  }
  // L'administrateur garde toujours la gestion des utilisateurs (anti-verrouillage)
  await db.query(`INSERT INTO role_permission(role, permission) VALUES ('admin','users.manage') ON CONFLICT DO NOTHING`);
}

export async function permissionsForRole(db: Db, role: Role): Promise<Set<string>> {
  const { rows } = await db.query<{ permission: string }>('SELECT permission FROM role_permission WHERE role=$1', [role]);
  return new Set(rows.map((r) => r.permission));
}
