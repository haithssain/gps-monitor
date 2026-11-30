# GPS Monitor Vehicle

Base technique du produit de suivi de flotte. Ce dossier est autonome et ne modifie pas le site vitrine Astro.

## Objectif du MVP

- Recevoir les positions de boîtiers GPS installés dans les véhicules, via SIM et protocoles adaptés.
- Afficher une flotte sur une carte, conserver l’historique et signaler les appareils hors ligne.
- Surveiller des zones dessinées (géorepérage) et des trajets (ligne avec corridor configurable).
- Déclencher des alertes par courriel et SMS lors d’une sortie confirmée.
- Gérer les offres récurrentes et les achats à paiement unique.
- Fournir une interface en français, anglais, allemand, arabe et chinois.

Le dépôt contient les fondations du domaine géospatial, une API de santé, des traductions de départ et un schéma de données. Il ne se connecte pas encore à un boîtier, un fournisseur cartographique, un service SMS/courriel ou un prestataire de paiement.

## Architecture cible

Commencer par un monolithe modulaire et un processus d’ingestion séparé; extraire des services seulement quand le volume ou les exigences opérationnelles le justifient.

```text
Boîtiers GPS / GPS embarqué
        │ protocoles derrière des adaptateurs
        ▼
Ingestion authentifiée ──► file durable ──► traitement télémétrie
                                              ├──► PostgreSQL + PostGIS
                                              ├──► moteur zones / trajets
                                              └──► outbox d’alertes ──► SMS / courriel

Application web multilingue ◄── API de flotte / événements temps réel
        │
        ├── MapLibre + fournisseur de tuiles interchangeable
        └── API de facturation interchangeable
```

### Modules

- `apps/api` : API HTTP, authentification, autorisation et endpoints de gestion.
- `apps/ingestion` (à créer) : adaptateurs de protocoles GPS, validation, déduplication et publication des positions.
- `apps/worker` (à créer) : calcul des transitions de zone, envoi avec reprise et déduplication des notifications.
- `apps/web` (à créer) : tableau de bord, gestion de flotte, carte et éditeur de géométries.
- `packages/domain` : règles pures et testables pour les géométries et les transitions.
- `packages/contracts` (à créer) : schémas versionnés partagés par API, interface et appareils.
- PostgreSQL/PostGIS : données métier et positions indexées spatialement; Redis/file durable pour les traitements asynchrones et le temps réel.

### Décisions structurantes

- **Multi-clients** : chaque ressource appartient à un tenant; l’API déduit le tenant de l’identité authentifiée et vérifie cette portée à chaque accès. Ajouter des tests d’isolation inter-tenant et, avant la production, des politiques PostgreSQL RLS.
- **GPS** : un adaptateur par fabricant/protocole normalise les messages en événements internes. Ne pas supposer qu’un appareil est compatible avant d’avoir validé son protocole, ses identifiants et son comportement hors réseau.
- **Suivi permanent** : la fréquence réelle dépend du boîtier, de la couverture cellulaire, de l’alimentation et du forfait SIM. Afficher l’heure de dernière position et un état « hors ligne » plutôt que promettre une disponibilité GPS continue.
- **Géométrie** : stocker des géométries WGS84 (EPSG:4326); index GiST pour les recherches spatiales. Un trajet est une ligne avec un corridor en mètres. Filtrer les écarts GPS transitoires par précision et confirmation de plusieurs positions avant d’alerter.
- **Carte** : MapLibre avec un fournisseur de tuiles configurable. Les tuiles publiques OpenStreetMap ne sont pas un service gratuit garanti pour une application à grande échelle; prévoir un fournisseur adapté et respecter ses conditions d’utilisation.
- **Notifications** : outbox transactionnelle, tentatives avec délais progressifs, idempotence et journal d’envoi. Les clés des fournisseurs restent côté serveur.
- **Facturation** : séparer les droits d’accès du prestataire. Modéliser abonnement mensuel et achat unique; un paiement unique du logiciel n’inclut pas automatiquement les coûts continus de SIM, données, hébergement ou SMS.
- **Internationalisation** : clés de traduction stables et indépendantes du texte. Prendre en charge RTL pour l’arabe, formats locaux et fuseaux horaires. Les alertes doivent utiliser la langue du destinataire.
- **Vie privée** : définir rétention et suppression des historiques, contrôle d’accès par rôle, consentement et obligations applicables avant lancement. Chiffrer les secrets et les communications.

## Démarrer les fondations

Prérequis : Node.js 18.20 ou plus récent.

```powershell
cd gps-monitor
npm test
npm start
```

L’API de départ écoute sur `http://localhost:3000` (ou `PORT`) et expose `GET /health/live`. Elle ne reçoit pas encore de données véhicule.

## Prochaines étapes recommandées

1. Choisir les boîtiers et protocoles; intégrer un appareil réel dans un environnement de test.
2. Ajouter authentification, rôles, API tenant-scoped et migrations PostGIS.
3. Créer le tableau de bord et l’éditeur de zones/trajets avec MapLibre.
4. Ajouter ingestion persistante, détection anti-rebond et outbox SMS/courriel.
5. Connecter le fournisseur de paiement choisi, puis faire vérifier les règles fiscales, l’achat unique et les renouvellements.
6. Déployer avec sauvegardes, observabilité, alertes de panne et tests de charge.
