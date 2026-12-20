# Flèche-back

PWA pour filmer son tir à l'arc et le revoir avec un délai réglable (1 à 30 s).

Le téléphone est posé sur un trépied face à l'archer : l'écran affiche ce que voit la
caméra avec X secondes de retard. On tire, on baisse l'arc, et on se regarde tirer.

## Fonctions

- Différé réglable de 1 à 30 s (boutons − / +, ou Réglages).
- **Revoir** : fige l'image et permet de parcourir les ~10 s qui précèdent et les
  secondes qui suivent. Lecture image par image et ralenti ¼× et ½×.
- Vignette du direct dans un coin (touchez-la pour la masquer).
- Choix de la caméra, de la qualité (480p / 720p / 1080p), de la cadence (24 / 30 / 60 i/s) et effet miroir.
- L'écran reste allumé (Wake Lock), plein écran, et fonctionne hors ligne une fois installée.
- Touchez l'image pour masquer les boutons.
- Clavier (tablette/ordinateur) : `Espace` revoir / lecture, `←` `→` image par image,
  `Échap` reprendre, `+` `-` délai.

## Squelette et mode auto (expérimental)

Deux options indépendantes des Réglages, qui détectent le corps de l'archer avec
[MediaPipe Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker),
directement sur le téléphone :

- **Afficher le squelette** : dessine le squelette sur l'image (côté gauche en jaune,
  côté droit en bleu), en différé comme en mode Revoir.
- **Mode auto** : remplace le différé (le réglage du délai est alors désactivé). L'écran
  montre le direct ; quand l'archer tourne la tête vers l'écran, l'app rejoue en boucle
  tout ce qui s'est passé depuis la dernière fois qu'il s'en est détourné (ou depuis
  son retour dans le champ, 40 s au plus), à la vitesse choisie (1×, ½× ou ¼×), puis
  revient au direct quand il se détourne. Le regard est déduit de la position du nez entre les
  oreilles, fiable à plusieurs mètres : placez le téléphone nettement sur le côté.

La bibliothèque (`vendor/mediapipe`, licence Apache 2.0, version 1.5.0 du paquet npm
`@mediapipe/tasks-vision`) est servie par l'app. Le modèle « lite » est téléchargé depuis
le serveur de Google la première fois, puis gardé en cache. Les analyses tournent à
15 par seconde au plus, sur le GPU, avec repli sur le CPU si le GPU est absent ou trop
lent ; si même le CPU est trop lent, le mode auto se désactive.

## Fonctionnement

Les images de la caméra sont capturées sur un canvas puis compressées en JPEG (le
navigateur le fait en natif). Elles sont gardées en mémoire dans un tampon circulaire
qui couvre `délai + 10 s`. L'affichage montre l'image prise il y a `délai` secondes.
Rien n'est enregistré ni envoyé : tout reste dans la mémoire du téléphone.

Comptez environ 3 Mo par seconde en 720p à 30 i/s, soit environ 120 Mo pour un délai de 30 s.
En 1080p à 60 i/s, la mémoire utilisée est nettement plus élevée : préférez des délais courts.

## Lancer en local

```sh
python3 -m http.server 8000
```

Puis ouvrez `http://localhost:8000`. La caméra n'est autorisée qu'en HTTPS, ou sur
`localhost` : pour tester sur le téléphone, il faut un hébergement HTTPS.

## Héberger

Ce sont uniquement des fichiers statiques, sans étape de build. N'importe quel
hébergement HTTPS convient : GitHub Pages, Netlify (glisser-déposer du dossier),
Cloudflare Pages…

Après une modification, changez `CACHE` dans `sw.js` (`flecheback-v2`, …) pour que
les téléphones récupèrent la nouvelle version.

## Installer sur le téléphone

- **iPhone (Safari)** : Partager → « Sur l'écran d'accueil ».
- **Android (Chrome)** : menu ⋮ → « Installer l'application ».
