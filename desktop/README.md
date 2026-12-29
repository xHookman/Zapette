# Zapette pour Windows (test)

La même chose que Zapette sur Android TV, dans une fenêtre sur l'ordinateur :
les chaînes en direct, le guide TV, le replay et l'explorateur de Catch-up TV & More.

## Installer

Sur la page des versions GitHub, prendre **Zapette pour Windows (test)**, télécharger
`Zapette-Setup-….exe` et le lancer. Windows peut prévenir que l'application n'est pas
signée : « Informations complémentaires », puis « Exécuter quand même ».

Au premier lancement, Zapette télécharge l'extension Catch-up TV & More (quelques secondes).

## Utiliser

- Cliquer sur une chaîne pour la regarder ; dans le lecteur : ↑ ↓ (ou Page préc./suiv.)
  pour zapper, F ou double-clic pour le plein écran, Espace pour pause, Échap pour revenir.
- Paramètres : source du guide TV, mise à jour de l'extension, journal pour l'aide
  (le texte se copie et s'envoie tel quel).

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
