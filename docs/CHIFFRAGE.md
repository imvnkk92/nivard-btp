# Méthode de chiffrage — NIVARD BTP Gestion

Le même moteur (`shared/pricing.ts`) calcule les prix côté serveur et dans l'écran de saisie : ce qui s'affiche pendant la saisie est exactement ce qui est enregistré. Calculs en décimal exact, arrondi au centime sur les résultats.

## Chaîne de calcul (pour 1 unité d'ouvrage)

| Étape | Formule |
|---|---|
| Coût d'un composant | quantité × (1 + perte %) × prix unitaire HT |
| **Déboursé sec (DS)** | somme des composants : matériaux + main-d'œuvre + matériel + transport + évacuation + sous-traitance |
| Frais de chantier (FC) | DS × taux FC |
| Frais généraux (FG) | (DS + FC) × taux FG |
| **Prix de revient (PR)** | DS + FC + FG |
| **Prix de vente HT (PV)** | selon la méthode choisie (ci-dessous) |
| Marge brute | PV − PR |
| **Taux de marque** | marge ÷ PV (marge sur le prix de vente) |
| **Taux de majoration** | marge ÷ PR (marge sur le coût) |
| Coefficient effectif | PV ÷ DS |

Main-d'œuvre : quantité = heures par unité ; prix vide = taux horaire par défaut (Paramètres, 45 € HT/h à l'installation).

## Les trois méthodes

1. **Déboursé + frais + marge** (par défaut) : PV = PR ÷ (1 − taux de marque).
   Exemple contrôlé par les tests : achat 100 € HT, marge 20 % → **125 € HT** (et non 120 €, qui ne donnerait que 16,67 % de marge).
2. **Coefficient** : PV = DS × K. K couvre frais et marge ; frais de chantier et généraux restent calculés pour afficher la marge réelle.
3. **Prix imposé** : PV saisi (prix du marché, prix BPU…) ; le logiciel montre la marge obtenue.

## Taux de marque ≠ taux de majoration

| Taux de marque | Taux de majoration équivalent |
|---|---|
| 10 % | 11,11 % |
| 20 % | 25 % |
| 25 % | 33,33 % |
| 30 % | 42,86 % |

« +20 % sur le coût » donne seulement **16,67 %** de marque.

## Pas de double comptage
Les frais de chantier et frais généraux sont des pourcentages du déboursé, appliqués une seule fois. Ne pas les inclure aussi dans les prix unitaires des composants (par exemple un taux horaire « tout compris » + des frais généraux = double comptage).

## Alertes
- **Vente à perte** : PV < PR.
- **Marge faible** : taux de marque sous le seuil des Paramètres (10 % par défaut).
- **Sans coût** : déboursé nul.
- **Prix manquant** : composant avec quantité mais sans prix unitaire.

## Paramètres par défaut et prix figés
Les taux vides d'un ouvrage reprennent les valeurs des Paramètres. Quand ces valeurs changent, toute la bibliothèque est recalculée et chaque variation est historisée. Les devis (lot 3) copient les prix au moment du chiffrage : ils ne sont jamais modifiés par la suite.

## Fiabilité des prix
Chaque ouvrage indique sa source, sa date, sa zone et sa fiabilité (Vérifié / Estimation / À valider). Aucun prix de marché n'est fourni par défaut : la bibliothèque se constitue à partir des devis fournisseurs, des tarifs de l'entreprise et des chantiers passés, ou par import de données détenues légalement.
