/** Libellés et couleurs des statuts (badge : [libellé, couleur]). */
type M = Record<string, [string, string]>;
export const QUOTE_STATUS: M = { brouillon: ['Brouillon', 'grey'], envoye: ['Envoyé', 'blue'], accepte: ['Accepté', 'green'], refuse: ['Refusé', 'red'], expire: ['Expiré', 'orange'], annule: ['Annulé', 'grey'], remplace: ['Remplacé', 'grey'] };
export const TEMPLATES: Record<string, string> = { particulier: 'Particulier', professionnel: 'Professionnel', marche_public: 'Marché public' };
export const SITE_STATUS: M = { preparation: ['En préparation', 'grey'], en_cours: ['En cours', 'blue'], suspendu: ['Suspendu', 'orange'], termine: ['Terminé', 'green'] };
export const INVOICE_TYPE: Record<string, string> = { acompte: 'Acompte', situation: 'Situation', facture: 'Facture', avoir: 'Avoir' };
export const PO_STATUS: M = { brouillon: ['Brouillon', 'grey'], envoyee: ['Envoyée', 'blue'], partielle: ['Livrée partiellement', 'orange'], livree: ['Livrée', 'green'], annulee: ['Annulée', 'grey'] };
export const SINV_STATUS: M = { a_payer: ['À payer', 'orange'], payee: ['Payée', 'green'], annulee: ['Annulée', 'grey'] };
export const TS_STATUS: M = { declare: ['Déclarées', 'orange'], valide: ['Validées', 'green'], refuse: ['Refusées', 'red'] };
export const TENDER_STATUS: M = { a_etudier: ['À étudier', 'grey'], a_chiffrer: ['À chiffrer', 'blue'], abandonne: ['Abandonné', 'grey'], en_preparation: ['En préparation', 'orange'], depose: ['Déposé', 'blue'], gagne: ['Gagné', 'green'], perdu: ['Perdu', 'red'] };
export const CONNECTOR_STATUS: M = { connecte: ['Connecté', 'green'], authentification_requise: ['Authentification requise', 'orange'], import_disponible: ['Import disponible', 'blue'], acces_non_disponible: ['Accès non disponible', 'grey'], erreur_temporaire: ['Erreur temporaire', 'red'], prix_non_verifie: ['Prix non vérifié', 'orange'], non_teste: ['Jamais lancé', 'grey'] };
export const PRICE_STATUS: M = { catalogue: ['Catalogue public', 'blue'], pro: ['Prix pro', 'blue'], negocie: ['Négocié NIVARD', 'green'], estime: ['Estimé', 'orange'], non_verifie: ['Non vérifié', 'red'] };
export const VERIF: M = { verifie: ['Vérifié', 'green'], perime: ['Périmé', 'orange'], non_verifie: ['Non vérifié', 'red'] };
export const CATEGORIES: Record<string, string> = { materiau: 'Matériaux', main_oeuvre: 'Main-d\'œuvre', materiel: 'Matériel / location', transport: 'Transport', evacuation: 'Évacuation', sous_traitance: 'Sous-traitance', frais: 'Frais', vente: 'CA HT' };
export const ENTRY_KIND: Record<string, string> = { compte_rendu: 'Compte rendu', incident: 'Incident', reserve: 'Réserve', photo: 'Photo', document: 'Document' };
export const PAY_METHOD: Record<string, string> = { virement: 'Virement', cheque: 'Chèque', especes: 'Espèces', carte: 'Carte', prelevement: 'Prélèvement', compensation: 'Compensation', retenue_garantie: 'Libération retenue de garantie' };
export const DPGF_ALERT_TONE = (a: string) => (['prix_sous_cout', 'unite_differente', 'unite_inconnue', 'total_incoherent', 'sans_prix'].includes(a) ? 'red' : a === 'non_valide' ? 'grey' : 'orange');
