#!/bin/bash
# Bordée — passage de rattrapage de la veille, sur le Mac de Steve, le lundi
# vers 9 h (launchd, voir app.bordee.veille.plist). Relit seulement les
# textes que le robot de la nuit (GitHub) n'a pas pu lire, depuis la
# connexion de la maison, et affiche dans Chrome sans fenêtre les pages
# faites en JavaScript. Aucun crédit Claude.
#
# Le secret vient du trousseau du Mac (service « bordee-veille-ingest »),
# jamais d'un fichier.
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
DIR="${BORDEE_VEILLE_DIR:-$HOME/bordee-veille}"
cd "$DIR"
git pull --quiet --ff-only
npm ci --silent --no-audit --no-fund
export VEILLE_INGEST_URL="https://ybjqtjfhcmxiornavbde.supabase.co/functions/v1/veille_ingest"
VEILLE_INGEST_SECRET="$(security find-generic-password -s bordee-veille-ingest -w)"
export VEILLE_INGEST_SECRET
mkdir -p "$HOME/Library/Logs/bordee-veille"
node src/main.ts --rattrapage --navigateur --trigger cron \
  --registry https://bordee.app/veille/textes-surveilles.json \
  --report "$HOME/Library/Logs/bordee-veille/rapport-$(date +%Y-%m-%d).json" "$@"
