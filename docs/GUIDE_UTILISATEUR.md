# Guide utilisateur — NIVARD BTP Gestion (v0.9)

## Première connexion
1. Ouvrez l'adresse du logiciel dans votre navigateur (ordinateur, tablette ou téléphone).
2. Saisissez l'e-mail et le mot de passe fournis par l'administrateur.
3. Si le mot de passe est provisoire, choisissez-en un nouveau : 12 caractères minimum, avec au moins 3 types parmi minuscules, majuscules, chiffres et symboles.

Après 5 erreurs de mot de passe, le compte est bloqué 15 minutes (l'administrateur peut le débloquer).

## Paramètres de l'entreprise (menu Administration › Paramètres)
À remplir **avant** d'éditer des devis et factures. Le tableau de bord indique ce qui manque.
- **Identité** : raison sociale, SIRET, APE, RCS, n° TVA intracommunautaire. Le SIRET et le n° de TVA sont contrôlés (clé de calcul).
- **Banque** : l'IBAN est contrôlé et imprimé sur les factures.
- **Assurance décennale** : mention obligatoire sur les devis et factures du bâtiment.
- **Logo** : PNG ou JPEG, 5 Mo maximum. Il apparaîtra en haut des documents.
- **Valeurs par défaut** : validité des devis, conditions de règlement, pénalités, pieds de page, conditions générales, TVA par défaut.
- **Chiffrage par défaut** : taux horaire, frais de chantier, frais généraux, marge cible.
  La marge cible est un **taux de marque** (sur le prix de vente) : 20 % → un article acheté 100 € HT est vendu 125 € HT.

Cliquez sur **Enregistrer les paramètres** ; un champ en rouge indique une erreur à corriger.

### Taux de TVA
Les taux 20 %, 10 %, 5,5 % et l'autoliquidation sont préinstallés. Un taux n'est jamais supprimé (les anciens documents en dépendent) : décochez « Actif » pour ne plus le proposer. Les taux réduits supposent l'attestation du client.

### Numérotation
Exemple : `D2026-0001` pour le premier devis de 2026. Les numéros sont attribués à la validation, sans trou ni doublon, et repartent à 1 chaque année. Le format n'est modifiable que tant qu'aucun numéro n'a été attribué dans l'année.

## Utilisateurs et droits (administrateur)
- **Créer un compte** : nom, e-mail, rôle, mot de passe provisoire (à communiquer de vive voix ou par un canal séparé).
- **Rôles** : Administrateur, Direction, Administratif, Conducteur de travaux, Consultation.
- **Droits par rôle** : cochez/décochez puis **Enregistrer les droits**. L'administrateur garde toujours tous les droits, et il reste toujours au moins un administrateur actif.
- Désactiver un compte ou réinitialiser son mot de passe le déconnecte immédiatement.

## Journal d'audit
Liste des connexions, échecs de connexion et modifications importantes, avec date, auteur et adresse IP. Il ne peut être ni modifié ni effacé.

## Clients et prospects (menu Clients)
- **Créer** : « + Nouveau client ». Un avertissement s'affiche si une fiche du même nom ou du même SIRET existe déjà.
- **Fiche client** : coordonnées de facturation, puis onglets :
  - *Suivi* : notes, appels, comptes rendus et **relances** (avec date). Les relances des 7 prochains jours apparaissent sur l'accueil ; cochez « faite » une fois traitée.
  - *Contacts* : plusieurs interlocuteurs, dont un principal.
  - *Adresses de chantier* : réutilisées par les devis (digicode, gardien…).
  - *Pièces jointes* : PDF, images, Excel, Word.
- Un client n'est jamais supprimé (il peut avoir des devis et factures) : **Archiver** le retire des listes.
- **Import** : Excel ou CSV (le CSV « ; » enregistré par Excel est accepté). Le logiciel analyse d'abord le fichier et affiche un rapport ; rien n'est enregistré tant qu'une erreur subsiste. Les doublons sont ignorés.

## Bibliothèque de prix (menu Bibliothèque de prix)
Chaque **ouvrage** (ex. « Faïence murale 20×20 collée ») est décomposé pour 1 unité en composants : matériaux (quantité, perte, prix d'achat), main-d'œuvre (heures), matériel, transport, évacuation, sous-traitance.
- Le panneau **Calcul du prix** se met à jour en direct : déboursé sec, frais, prix de revient, prix de vente, marge, taux de marque et de majoration. Méthode de calcul expliquée dans [CHIFFRAGE.md](CHIFFRAGE.md).
- Laisser un taux vide = valeur par défaut des Paramètres.
- **Simuler un autre prix** : tapez un prix de vente pour voir immédiatement la marge, sans rien enregistrer.
- Renseignez **source, date et fiabilité** du prix. « À valider » signale un prix à confirmer.
- **Historique** : chaque changement de prix est conservé.
- **Sélection multiple** : ajuster les prix matériaux de ± x %, fixer une marge, changer la fiabilité, archiver.
- **Excel** : « Modèle d'import » pour démarrer, « Exporter » pour travailler sur la bibliothèque dans Excel puis la réimporter.

Les conducteurs de travaux et la consultation voient les prix de vente mais pas les coûts ni les marges.

## Devis (menu Devis)
1. **+ Nouveau devis** : client, objet, adresse des travaux. Le modèle (particulier, professionnel, marché public) se choisit selon le type de client.
2. **Lignes** : « + Lot » / « + Sous-lot » pour structurer, « + Ouvrage de la bibliothèque » pour reprendre un ouvrage chiffré (prix et déboursé sont **copiés** : modifier ensuite la bibliothèque ne change pas ce devis), « + Ligne libre » pour une prestation ponctuelle. Bouton **Opt** = option chiffrée mais non comprise dans le total.
3. Le panneau **Totaux** affiche HT, TVA par taux, TTC, acompte, prix de revient et marge (si vous avez le droit de voir les coûts) et signale les lignes sans prix ou vendues sous le coût.
4. **Marquer envoyé** fige la version : elle ne peut plus être modifiée. Pour corriger, **Nouvelle version** (V2…).
5. **Accepté par le client** : nom du signataire, date, signature scannée éventuelle. Le chantier est créé avec son budget. Toute modification ultérieure passe par **+ Avenant**.
6. Depuis un devis accepté : **Facture d'acompte** et **Facture finale** (sans situations).

Une ligne libre sans déboursé n'a pas de coût prévu : le chantier affichera alors « budget incomplet » tant que vous n'aurez pas ajusté le budget.

## Chantiers (menu Chantiers)
- Vues **Liste**, **Kanban** (glissez une carte pour changer le statut) et **Planning** (barres par chantier et tâches datées ; trait orange = aujourd'hui).
- Fiche chantier :
  - *Synthèse* : vente, budget/réel/engagé par poste, marge prévue et projetée, alertes. **Ajuster le budget** garde l'origine visible.
  - *Planning* : tâches et jalons, avancement.
  - *Heures* : heures pointées sur le chantier.
  - *Dépenses* : petites dépenses directes ; les factures fournisseurs imputées au chantier s'ajoutent automatiquement.
  - *Journal & photos* : comptes rendus, incidents, réserves (bouton Lever), photos avant/pendant/après (l'appareil photo s'ouvre sur téléphone), documents. Cochez « DOE » pour les pièces à joindre au dossier des ouvrages exécutés.
  - *Situations & factures* : états de situation en % cumulé par ligne, puis facture de situation.
  - *Documents* : PV de réception, liste des réserves, DOE assemblé.

## Heures (menu Heures)
- **Saisie rapide** (adaptée au téléphone) : salarié, chantier, date, heures normales / sup. / trajet avec les boutons − et +. 24 h maximum par jour et par salarié.
- **Validation & export** : sélectionnez puis Valider / Refuser. Seules les heures **validées** comptent dans le coût réel du chantier. Export Excel pour la paie.
- **Salariés** : coût horaire chargé (un changement ne s'applique qu'aux heures saisies ensuite).

## Achats (menus Achats & fournisseurs, Comparateur de prix)
- **Demandes de prix** : une liste envoyée à plusieurs fournisseurs ; saisissez leurs réponses, le comparatif classe les réponses complètes et à jour. **Attribuer** prépare une commande en brouillon.
- **Commandes** : rien n'est envoyé par le logiciel. **Valider et marquer envoyée** = vous confirmez avoir transmis le bon de commande (PDF). Puis **Réception** (partielle possible) et **Saisir la facture fournisseur**.
- **Prix & écarts** : historique des prix par fournisseur, hausses signalées, écarts entre prix prévu au chiffrage et prix acheté.
- **Comparateur** : importez les fichiers tarifs de vos fournisseurs ou saisissez les prix relevés. Chaque prix affiche son **statut** (catalogue, pro, négocié, estimé, non vérifié) et sa date ; seuls des produits ayant la même **clé d'équivalence** (choisie par vous) et la même unité sont comparés. Le coût réel tient compte du conditionnement, des pertes et de la livraison.

## Factures (menu Factures)
- Brouillon modifiable → **Valider et numéroter** : numéro définitif (F2026-0001…), document figé. Une erreur se corrige par **avoir**.
- La validation est refusée si une mention obligatoire manque (n° TVA de l'entreprise, adresse du client…) : le message indique quoi compléter.
- **+ Règlement** (partiel possible), **Relance** (lettres de niveau 1 à 3 à relire et envoyer vous-même), **Établir un avoir**.
- **Export comptable** : fichier CSV au format FEC, à faire valider par votre expert-comptable.

## Appels d'offres (menu Appels d'offres & DPGF)
- **Veille** : annonces BOAMP correspondant à vos profils, avec un **score expliqué** (métiers, zone, montant, références, délai). Ce score aide à trier ; ce n'est pas une probabilité de gain. « Créer le dossier » ouvre un dossier « à étudier ».
- **Dossier** : ajoutez les pièces. Le **RC** est analysé (date limite, visite, critères, pièces exigées…) avec le numéro de page ; ce qui n'est pas trouvé reste « à vérifier ». Le **CCTP** est découpé en articles consultables.
- **DPGF / BPU / DQE** (.xlsx) : lignes rapprochées de la bibliothèque, contrôlées (unités, quantités, prix sous le coût). Validez ligne à ligne, puis **Générer la copie complétée** : le fichier de l'acheteur est rempli en conservant sa mise en forme. Ouvrez-le dans Excel et contrôlez les totaux avant dépôt.
- **Mémoire technique** : trame Word construite à partir du *Profil & références* (à rédiger une fois) et des contraintes du dossier ; les manques sont signalés « [À COMPLÉTER] ».
- **Dépôt** : l'offre se dépose toujours **par vous** sur la plateforme de l'acheteur. « J'ai déposé l'offre » enregistre seulement la date du dépôt.

## Tableau de bord
CA signé (devis et avenants acceptés), facturé (avoirs déduits), encaissé, reste à encaisser et retards, devis en attente, rentabilité des chantiers actifs, factures fournisseurs à payer, retenues de garantie à récupérer, échéances des appels d'offres. Choisissez la période en haut de page. Les montants financiers ne sont visibles qu'avec le droit « Tableau de bord financier ».
