# Bordée — veille des textes de loi

Robot qui relit chaque lundi les textes de loi officiels cités par
[Bordée](https://bordee.app), le journal de bord des plaisanciers, pour
repérer ce qui change.

- La liste des textes suivis (titre, pavillon, adresse officielle) est publiée
  par le site : <https://bordee.app/veille/textes-surveilles.json>.
- Le robot s'identifie (`BordeeVeille/1.0`), respecte `robots.txt`, ne lit
  qu'une page à la fois par site, avec au moins 3 secondes entre deux
  requêtes, et ne contourne aucun blocage : un site qui refuse les robots
  est simplement noté « non surveillé ».
- Quand un État publie ses textes en données ouvertes, le robot lit cette
  version plutôt que la page faite pour les humains : XML de Retsinformation
  (Danemark), données ouvertes Finlex (Finlande), API e-Gov (Japon), fichiers
  du CFR sur govinfo.gov (États-Unis). Voir `src/official.ts`.
- Le lundi vers 9 h, un passage de rattrapage tourne sur le Mac de
  Bordée (`mac/veille-mac.sh`) : seulement les textes que le passage de la
  nuit n'a pas pu lire. Les pages faites en JavaScript y sont affichées par
  Chrome sans fenêtre. Une page de défi anti-robot n'est jamais contournée.
- Ce qu'il lit est envoyé à Bordée, qui compare avec la version précédente.

Le même dépôt lance aussi, chaque jour, le relevé des chiffres de recherche
Google de bordee.app (workflow « Relevé Search Console ») : un simple appel à
Bordée, qui lit lui-même ces chiffres en lecture seule.

Il lit enfin, le mardi et le vendredi, les listes de sujets de quelques forums
nautiques (workflow « Veille des forums »), pour repérer les questions que
se posent les plaisanciers. Lecture seule : aucun compte, aucun message
posté, seuls le titre public d'un sujet et son lien sont gardés, jamais un
pseudo.

Contact : contact@bordee.app

Ce dépôt est une copie du dossier `tools/veille` du dépôt (privé) de Bordée,
mise à jour par `tools/veille/export-public.sh`.

```sh
npm ci
node src/main.ts --dry-run --registry https://bordee.app/veille/textes-surveilles.json
node src/forums-main.ts --dry-run
npx vitest run
```
