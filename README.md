# MandatoRappel v3

Synchronise automatiquement les matchs Valorant de **Mandatory (MDR)** dans un calendrier iCloud, et t'envoie des notifications push sur iPhone : nouveau match, match déplacé, résultat, panne.

Les matchs viennent de l'**API PandaScore** (plan gratuit) : toutes les compétitions de MDR (VCL France, VCT EMEA, qualifs…), sans scraping ni navigateur.

- Seuls les matchs **à venir et en cours** sont importés : aucun match passé n'est ajouté au calendrier.
- Les matchs terminés des dernières 48 h ne servent qu'à inscrire le score sur un match déjà présent (désactivable avec `NOTIFY_RESULTS=false`).
- Un match annulé disparaît du planning et est retiré du calendrier après 3 vérifications.

## Format des événements

- **Titre** : `MDR vs Joblife`, puis `✅ MDR 2–1 Joblife` / `❌ MDR 0–2 Joblife` une fois joué
- **Lieu** : `VCT · EMEA Kickoff: Europe - Qualifier 2027 · Group A · BO3`
- **Horaires** : début pile à l'heure officielle du match ; fin estimée selon le format (BO1 ≈ 1 h, BO3 ≈ 2 h 30, BO5 ≈ 4 h) + 30 min
- **Rappels** : la veille (24 h avant) et 15 min avant le début du match
- **Notes** : compétition, format, heure officielle, adversaire et son bilan, liens Twitch et site officiel
- **URL** : le stream du match (le stream officiel français s'il existe), tap direct depuis l'app Calendrier

## Installation

### 1. Secrets (Settings → Secrets and variables → Actions → *Secrets*)

| Secret | Valeur |
|---|---|
| `ICLOUD_USERNAME` | Ton identifiant Apple (e-mail) |
| `ICLOUD_APP_PASSWORD` | Un [mot de passe pour app](https://account.apple.com) (Connexion et sécurité → Mots de passe pour app) |
| `PANDASCORE_TOKEN` | Ton token PandaScore ([app.pandascore.co](https://app.pandascore.co), gratuit) |

### 2. Variables (même écran, onglet *Variables*) — toutes optionnelles

| Variable | Défaut | Rôle |
|---|---|---|
| `ICLOUD_CALENDAR_NAME` | `Matchs Mandatory` | Calendrier cible (doit exister et être modifiable) |
| `PANDASCORE_TEAM_ID` | `130451` | ID PandaScore de l'équipe suivie (Mandatory) |
| `TEAM_NAME` | `MDR` | Code de l'équipe suivie (affiché dans les titres) |
| `TEAM_ALIASES` | `Mandatory` | Autres noms de l'équipe, séparés par des virgules |
| `STREAM_URL` | `https://www.twitch.tv/zerator` | Lien de stream utilisé si PandaScore n'en donne pas |
| `NOTIFY_RESULTS` | `true` | Notifier les résultats |
| `NOTIFY_BACKENDS` | — | Services de notification, ex. `ntfy` ou `ntfy,pushcut` |

### 3. Lancer

**Actions → Sync MDR → iCloud → Run workflow**. Coche « Essai à blanc » pour un premier test sans rien écrire.

## Notifications push

### ntfy (recommandé : gratuit, sans compte)

1. Installe l'app **ntfy** (App Store) sur l'iPhone.
2. Abonne-toi à un sujet au nom long et imprévisible (ex. `mdr-sirlian-8f3k2q9x`) : sur ntfy.sh, quiconque connaît le nom peut lire le sujet.
3. Secret `NOTIFY_NTFY_TOPIC` = ce nom ; variable `NOTIFY_BACKENDS` = `ntfy`.
4. Lance le workflow avec **« Envoyer seulement une notification de test »**.

Chaque notification ouvre Twitch au tap, avec un bouton « Ouvrir Twitch ».

### Pushcut (pour l'app Raccourcis)

Secrets `NOTIFY_PUSHCUT_API_KEY` et `NOTIFY_PUSHCUT_NOTIFICATION_KEY` (nom de la notification Pushcut), ajoute `pushcut` à `NOTIFY_BACKENDS`.

La notification transmet au raccourci associé un JSON en entrée :

```json
{
  "kind": "new",
  "title": "🆕 MDR vs Joblife",
  "body": "Demain à 20:00 · BO3\nChallengers France · Semaine 4",
  "url": "https://www.twitch.tv/zerator",
  "match": { "id": "…", "start": "2026-11-13T19:00:00.000Z", "opponent": "Joblife", "opponentCode": "JL", "bestOf": 3, "competition": "Challengers France · Semaine 4", "status": "upcoming", "score": null, "outcome": null }
}
```

`kind` vaut `new`, `rescheduled`, `updated`, `result`, `removed`, `digest`, `error`, `fallback` ou `test`. Dans Raccourcis : *Obtenir le dictionnaire depuis l'entrée*, puis par exemple *Si kind est result* → *Énoncer le texte*.

### Autres services

| Service | Secrets | `NOTIFY_BACKENDS` |
|---|---|---|
| Pushover | `NOTIFY_PUSHOVER_API_TOKEN`, `NOTIFY_PUSHOVER_USER_KEY` | `pushover` |
| Telegram | `NOTIFY_TELEGRAM_BOT_TOKEN`, `NOTIFY_TELEGRAM_CHAT_ID` | `telegram` |
| Discord | `NOTIFY_DISCORD_WEBHOOK_URL` | `discord` |
| Webhook (IFTTT, Zapier…) | `NOTIFY_WEBHOOK_URL` | `webhook` |

Pour ntfy auto-hébergé : variable `NOTIFY_NTFY_SERVER` et secret `NOTIFY_NTFY_TOKEN`.

## Raccourci « Quand joue MDR ? » (sans rien configurer)

Dans Raccourcis : *Rechercher des événements du calendrier* (calendrier « Matchs Mandatory », date de début après maintenant, trier par date de début, limite 1) → *Énoncer* le titre et la date. Nomme-le « Quand joue MDR » pour le lancer avec Siri.

Le workflow publie aussi `matches.json` (prochain match, matchs à venir, derniers résultats) sur la branche `state`. Si le dépôt est public, un raccourci peut le lire avec *Obtenir le contenu de l'URL* sur `https://raw.githubusercontent.com/<compte>/<dépôt>/state/matches.json`.

## Fonctionnement

1. Interroge PandaScore : matchs à venir, en cours et terminés depuis moins de 48 h de l'équipe `PANDASCORE_TEAM_ID` (3 requêtes par run, sur 1000 autorisées par heure).
2. Ignore les matchs annulés et ceux dont l'adversaire n'est pas encore connu.
3. Compare avec l'état (branche `state`) : crée, met à jour ou supprime les événements iCloud. Un match passé n'est jamais créé.
4. Envoie les notifications, sauvegarde l'état (un seul commit, réécrit seulement si quelque chose change).

Si PandaScore ou iCloud ne répond pas, le run échoue et tu reçois une alerte push (1 fois par jour max).

## Publier sur GitHub / envoyer une mise à jour

Depuis ce dossier, dans le Terminal :

```bash
./publier.sh
```

Le script envoie tout sur `SirlianCassar/MandatoRappel-v2` (le crée en privé si GitHub CLI est installé), et ne pousse que s'il y a des changements. Ça marche aussi depuis un nouveau .zip décompressé : il repart de la version en ligne.

- Message personnalisé : `./publier.sh "Ajout de l'Ascension EMEA"`
- Autre dépôt : `REPO=SirlianCassar/MandatoRappel ./publier.sh`

## Développement

```bash
npm ci
npm test            # tests unitaires (données simulées)
npm run typecheck

# Essai réel sans écrire sur iCloud
PANDASCORE_TOKEN=… ICLOUD_USERNAME=… ICLOUD_APP_PASSWORD=… DRY_RUN=true DEBUG=true npm run sync
```
