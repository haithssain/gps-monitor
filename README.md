# GPS Monitor Vehicle

Base technique du produit de suivi de flotte. Ce dossier est autonome et ne modifie pas le site vitrine Astro.

## Objectif du MVP

- Recevoir les positions de boîtiers GPS installés dans les véhicules, via SIM et protocoles adaptés.
- Afficher une flotte sur une carte, conserver l’historique et signaler les appareils hors ligne.
- Surveiller des zones dessinées (géorepérage) et des trajets (ligne avec corridor configurable).
- Déclencher des alertes par courriel et SMS lors d’une sortie confirmée.
- Gérer les offres récurrentes et les achats à paiement unique.
- Fournir une interface en français, anglais, allemand, arabe et chinois.

Le dépôt contient une API REST versionnée, l’ingestion de positions, les premières règles géospatiales et un schéma de données. Les appareils doivent envoyer les positions normalisées à l’API; les adaptateurs de protocoles GPS, l’interface cartographique et les connexions aux fournisseurs SMS/courriel/paiement restent à intégrer.

## Architecture cible

Commencer par un monolithe modulaire déployé dans une région principale, puis répliquer le plan de données uniquement quand un marché, la latence ou la résidence des données l’exige. Un tenant est affecté à une région d’hébergement et les API régionales refusent les jetons destinés à une autre région.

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

- `apps/api` : API REST JSON `/v1`, authentification OIDC Bearer, OpenAPI/Swagger, CORS configuré, limites de requêtes et endpoints véhicules, traceurs, positions, géozones, règles d’alerte et droits de facturation.
- `apps/ingestion` (à créer) : adaptateurs de protocoles GPS, validation, déduplication et publication des positions.
- `apps/worker` (à créer) : calcul des transitions de zone, envoi avec reprise et déduplication des notifications.
- `apps/web` (à créer) : tableau de bord, gestion de flotte, carte et éditeur de géométries.
- `packages/domain` : règles pures et testables pour les géométries et les transitions.
- `packages/contracts` (à créer) : schémas versionnés partagés par API, interface et appareils.
- PostgreSQL/PostGIS : données métier et positions indexées spatialement; Redis/file durable pour les traitements asynchrones et le temps réel.

### Décisions structurantes

- **Multi-clients/régions** : chaque ressource appartient à un tenant; l’API déduit le tenant de `tenant_id` et, en environnement régional, compare `tenant_region` à `DATA_REGION`. Stocker `home_region` dans le registre du tenant et router le client vers cette région. Avant la production, ajouter des rôles et des politiques PostgreSQL RLS.
- **GPS/IoT international** : stocker fabricant/modèle, micrologiciel, fournisseur SIM, pays réseau et technologie radio; valider chaque appareil et chaque pays sur le terrain. Une SIM multi-réseau telle que KORE est une candidate à tester, pas une garantie de couverture mondiale.
- **Suivi permanent** : la fréquence réelle dépend du boîtier, de la couverture cellulaire, de l’alimentation et du forfait SIM. Afficher l’heure de dernière position et un état « hors ligne » plutôt que promettre une disponibilité GPS continue.
- **Géométrie** : stocker des géométries WGS84 (EPSG:4326); index GiST pour les recherches spatiales. Un trajet est une ligne avec un corridor en mètres. Filtrer les écarts GPS transitoires par précision et confirmation de plusieurs positions avant d’alerter.
- **Carte** : MapLibre avec un fournisseur de tuiles configurable. Les tuiles publiques OpenStreetMap ne sont pas un service gratuit garanti pour une application à grande échelle; prévoir un fournisseur adapté et respecter ses conditions d’utilisation.
- **Notifications** : outbox transactionnelle, tentatives avec délais progressifs, idempotence et journal d’envoi. Les clés des fournisseurs restent côté serveur.
- **Facturation** : séparer les droits d’accès du prestataire. Modéliser abonnement mensuel et achat unique; un paiement unique du logiciel n’inclut pas automatiquement les coûts continus de SIM, données, hébergement ou SMS.
- **Localisation commerciale** : préférences par tenant pour pays, langue, fuseau, devise et unités. Le code devise est validé au format ISO 4217 (`USD`, `CAD`, `EUR`…), mais l’éligibilité de paiement et les taxes dépendent du fournisseur et du pays de l’entreprise.
- **Internationalisation** : clés de traduction stables et indépendantes du texte. Prendre en charge RTL pour l’arabe, formats locaux et fuseaux horaires. Les alertes doivent utiliser la langue du destinataire.
- **Vie privée** : définir rétention et suppression des historiques, contrôle d’accès par rôle, consentement et obligations applicables avant lancement. Chiffrer les secrets et les communications.

## Construire et démarrer l’API

Prérequis : Node.js 20 ou plus récent.

```powershell
cd gps-monitor
npm install
npm run build
npm test
npm start
```

L’API écoute par défaut sur `http://localhost:3000`. Documentation interactive : `http://localhost:3000/docs`; OpenAPI : `http://localhost:3000/v1/openapi.json`. Santé : `GET /health/live`; disponibilité base de données : `GET /health/ready`.

Utiliser `apps/api/.env.example` comme liste de variables à définir dans l’environnement du processus (ou dans la configuration de lancement de l’IDE); l’API ne charge pas automatiquement `.env`. Renseigner PostgreSQL/PostGIS et les trois paramètres OIDC. En production, `DATA_REGION`, la base et la configuration OIDC sont obligatoires. Sans base, les endpoints métier répondent `503`; en local, les routes de santé et la documentation restent disponibles.

Appliquer le schéma à une base PostgreSQL avec PostGIS avant de démarrer :

```powershell
psql $env:DATABASE_URL -f infra/postgres/001_initial_schema.sql
psql $env:DATABASE_URL -f infra/postgres/002_tracker_tokens.sql
psql $env:DATABASE_URL -f infra/postgres/003_international_tenant_settings.sql
```

La migration 003 ajoute les préférences et la région du tenant. Assigner `home_region` pour chaque tenant existant avant de le réactiver; la contrainte non validée bloque les nouveaux tenants sans région, sans inventer une région par défaut. Les jetons OIDC des clients doivent contenir `tenant_id` et `tenant_region`, et `tenant_region` doit correspondre au `DATA_REGION` de l’API. Un écart répond `421` sans interroger les données métier.

Exemple de provisionnement d’un tenant; choisir sa région et ses préférences selon son contrat et les exigences du marché :

```sql
INSERT INTO tenants (id, name, home_region, country_code, default_locale, time_zone, currency)
VALUES (
  '11111111-1111-4111-8111-111111111111',
  'Example Fleet',
  'eu-west-1',
  'FR',
  'fr',
  'Europe/Paris',
  'EUR'
);
```

### Contrat mobile

- Les applications iOS/Android utilisent JSON HTTPS et `Authorization: Bearer <OIDC access token>`. Le jeton doit avoir des revendications signées `tenant_id` et `tenant_region`, et son audience doit correspondre à `OIDC_AUDIENCE`.
- Une application OIDC mobile native doit utiliser Authorization Code + PKCE auprès du fournisseur d’identité; l’API ne collecte ni mot de passe ni secret client mobile.
- Enregistrer un véhicule : `POST /v1/vehicles`; créer un traceur : `POST /v1/trackers`. Le `deviceToken` retourné une seule fois doit être conservé de façon sécurisée dans le traceur.
- Envoyer une position : `POST /v1/trackers/{trackerId}/positions`, avec `X-Tracker-Token` et un `messageId` stable pour la déduplication. Les applications mobiles ne devraient pas réutiliser ce secret de traceur.
- Créer des règles d’alerte : `POST /v1/alert-rules` (courriel ou téléphone E.164); consulter les droits d’abonnement/achat unique : `GET /v1/billing/entitlements`.
- Lire et modifier les paramètres régionaux et la durée de conservation : `GET/PATCH /v1/tenant/preferences`. `home_region` est en lecture seule par l’API; déplacer un tenant exige une migration opérée et vérifiée.
- Les listes et historiques utilisent `limit` (1–100) et un curseur opaque `nextCursor`; les géométries utilisent GeoJSON WGS84 (longitude, latitude).
- Le CORS accepte seulement les origines explicites de `CORS_ORIGINS`; les clients natifs sans en-tête `Origin` sont acceptés. Pour tester depuis un appareil physique, définir `HOST=0.0.0.0` et autoriser l’origine du client Web si nécessaire.
- Sur émulateur Android, l’hôte de développement est généralement `10.0.2.2`; sur simulateur iOS, utilisez `localhost`. Un appareil physique doit utiliser l’adresse LAN du PC. En production, utiliser HTTPS.
- Le fournisseur OIDC est générique et se configure avec issuer, URL JWKS et audience. Bell peut être votre opérateur SIM/télécom; il n’est pas utilisé comme fournisseur d’identité OIDC.

Les variables `MAPS_PROVIDER`, `SMS_PROVIDER`, `EMAIL_PROVIDER`, `PAYMENT_PROVIDER` et `CONNECTIVITY_PROVIDER` valident la sélection envisagée (Mapbox/Google, Twilio/Sinch, AWS SES/Postmark, Stripe/Moneris, KORE/Bell/TELUS/Rogers). Elles ne connectent pas à elles seules les comptes fournisseurs : les adaptateurs, clés et contrats restent à intégrer/configurer.

La tâche `npm run retention:purge` supprime par lots les anciennes positions uniquement pour les tenants de `DATA_REGION` ayant une politique `locationRetentionDays` explicitement définie. La planifier dans chaque région (par exemple quotidiennement); la rétention des sauvegardes, journaux et exports doit aussi être définie séparément. La création des règles d’alerte et la lecture des droits de facturation sont disponibles; le traitement des sorties de périmètre, l’envoi effectif SMS/courriel et les webhooks de paiement nécessitent encore leurs workers/intégrations.

## Prochaines étapes recommandées

1. Choisir les premiers pays pilotes même avec une ambition mondiale; faire vérifier confidentialité, résidence, transferts, taxes et règles d’envoi SMS dans ces pays.
2. Provisionner les tenants dans une région, émettre les claims OIDC régionaux et tester l’isolation avant d’activer un marché.
3. Valider boîtiers/SIM multi-opérateurs sur routes réelles, avec fréquences, consommation, itinérance et compatibilité radio documentées.
4. Implémenter les adaptateurs réels Mapbox/Google, Twilio/Sinch, SES/Postmark et Stripe/Moneris avec secrets conservés côté serveur.
5. Ajouter le worker géospatial/outbox, tests de charge, sauvegardes et rétention cohérente des données et backups.
