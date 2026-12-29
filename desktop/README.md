# Zapette pour Windows (test)

La même chose que Zapette sur Android TV, dans une fenêtre sur l'ordinateur :
les chaînes en direct, le guide TV, le replay et l'explorateur de Catch-up TV & More.

## Installer

Sur la page des versions GitHub, prendre **Zapette pour Windows (test)**, télécharger
`Zapette-Setup-….exe` et le lancer. Windows peut prévenir que l'application n'est pas
signée : « Informations complémentaires », puis « Exécuter quand même ».

Au premier lancement, Zapette télécharge l'extension Catch-up TV & More (quelques secondes).

## Utiliser

- **Accueil** : ce qui passe en ce moment, la reprise des replays, ce soir à la télé.
- **Guide TV** : un clic montre les programmes d'une chaîne, un double clic la lance. Un
  programme déjà commencé ou passé se revoit depuis le début si la chaîne le permet. Glisser
  une chaîne la déplace dans la liste.
- **Replay, Explorer** : clic droit sur un élément pour l'ajouter aux favoris, le masquer…
- **Paramètres** : comptes (TF1+, M6+…), pays, sous-titres, zapping, source du guide, mises à jour.
- Dans le lecteur : ↑ ↓ pour zapper, 0-9 pour un numéro, ← → pour reculer ou avancer, Espace
  pour la pause, L pour les chaînes, F pour le plein écran, Échap pour revenir (la chaîne
  continue dans un coin). Toutes les touches : Paramètres › À propos.
- Une chaîne ne marche pas : « Journal pour l'aide », Copier, et envoyer le texte tel quel.

## Comment c'est fait

| Dossier | Rôle |
|---|---|
| `backend/server.py` | serveur local (127.0.0.1 seulement) qui fait tourner l'extension avec le code Python de l'appli Android (`app/src/main/python`) |
| `ui/` | l'interface (HTML/JS) et le lecteur Shaka Player (HLS, DASH, Widevine) |
| `app/` | la fenêtre : Electron for Content Security de castlabs (Chromium avec Widevine) |

Le build (`.github/workflows/windows.yml`, branche `windows`) assemble un Python 3.11
privé (version « embeddable » de python.org), les paquets de l'appli Android, le serveur,
l'interface et la fenêtre, puis publie l'installateur dans la pré-version `windows-test`.

Pour essayer sans installer (développement) : `pip install -r backend/requirements.txt`,
puis dans `app/` : `npm install`, `npm run vendor`, `npm start`.
