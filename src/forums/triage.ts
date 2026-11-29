// Premier tri, sans IA : un sujet est gardé si son titre touche à ce que fait
// Bordée. Une liste de mots par langue et par thème, tirée du lexique
// (docs/acquisition/lexique-bordee.md). Large exprès : la liste brute se
// règle avec le bouton « Hors sujet » de l'admin pendant la période pilote.

import type { ForumLang } from './sources.ts';

export const THEMES = [
  'journal',
  'pavillon',
  'armement',
  'quarts',
  'gestes',
  'securite',
  'suivi',
  'maree_meteo',
  'entretien',
] as const;
export type Theme = (typeof THEMES)[number];

/** Mots sans accent, en minuscules. Un mot finissant par « * » est un début de mot. */
const WORDS: Readonly<
  Record<ForumLang, Readonly<Record<Theme, readonly string[]>>>
> = {
  fr: {
    journal: [
      'journal de bord',
      'livre de bord',
      'carnet de bord',
      'logbook',
      'log book',
    ],
    pavillon: [
      'pavillon',
      'immatricul*',
      'francisation',
      'lettre de pavillon',
      'papiers du bateau',
    ],
    armement: [
      'armement',
      'division 240',
      'd240',
      'materiel de securite',
      'equipement obligatoire',
      'obligatoire*',
      'gilet*',
      'radeau',
      'fusee*',
      'extincteur*',
      'vhf',
      'balise de detresse',
    ],
    quarts: [
      'quart',
      'quarts',
      'navigation de nuit',
      'naviguer de nuit',
      'veille de nuit',
    ],
    gestes: [
      'mouillage*',
      'mouiller',
      'prise de ris',
      'prendre un ris',
      'ris',
      'a la cape',
    ],
    securite: [
      'avarie*',
      'homme a la mer',
      'assurance*',
      'sinistre*',
      'detresse',
      'mayday',
      'remorquage',
    ],
    suivi: [
      'suivi en direct',
      'position en direct',
      'partage de position',
      'tracker',
      'tracking',
    ],
    maree_meteo: [
      'maree*',
      'marnage',
      'bulletin meteo',
      'meteo marine',
      'beaufort',
    ],
    entretien: ['heures moteur', 'heure moteur', "carnet d'entretien"],
  },
  de: {
    journal: ['logbuch*', 'schiffstagebuch', 'bordbuch'],
    pavillon: [
      'flagge',
      'flaggenzertifikat',
      'internationaler bootsschein',
      'registrier*',
    ],
    armement: [
      'ausrustungspflicht',
      'pflichtausrustung',
      'sicherheitsausrustung',
      'mindestausrustung',
      'rettungsweste*',
      'rettungsinsel*',
      'seenotsignal*',
      'feuerloscher',
      'ukw',
    ],
    quarts: ['wache', 'wachplan', 'wachsystem', 'nachtfahrt*', 'nachtsegeln'],
    gestes: ['ankern', 'anker', 'reffen', 'reff', 'beidrehen', 'beiliegen'],
    securite: [
      'havarie*',
      'mann uber bord',
      'versicherung*',
      'seenot',
      'gutachter',
    ],
    suivi: ['tracking', 'live tracking', 'positionsmeldung'],
    maree_meteo: [
      'gezeiten*',
      'tide',
      'tidenkalender',
      'seewetter*',
      'wetterbericht',
      'beaufort',
    ],
    entretien: ['motorstunden', 'betriebsstunden', 'wartungsbuch'],
  },
  it: {
    journal: ['giornale di bordo', 'libro di bordo', 'diario di bordo'],
    pavillon: ['bandiera', 'immatricolaz*', 'licenza di navigazione'],
    armement: [
      'dotazioni',
      'obbligator*',
      'giubbott*',
      'zattera',
      'razzi',
      'estintor*',
      'vhf',
      'epirb',
    ],
    quarts: ['turni di guardia', 'navigazione notturna'],
    gestes: ['ancoraggio', 'ancora', 'terzarol*', 'alla cappa'],
    securite: [
      'avaria',
      'avarie',
      'uomo a mare',
      'assicurazion*',
      'sinistro',
      'perito',
      'soccorso',
    ],
    suivi: ['tracking', 'tracciamento'],
    maree_meteo: ['marea', 'maree', 'bollettino', 'beaufort'],
    entretien: ['ore motore', 'tagliando'],
  },
  en: {
    journal: ['logbook*', 'log book', "ship's log", 'deck log'],
    pavillon: ['flag state', 'registration', 'flagged'],
    armement: [
      'safety equipment',
      'required equipment',
      'life jacket*',
      'lifejacket*',
      'liferaft',
      'life raft',
      'flares',
      'epirb',
      'vhf',
    ],
    quarts: [
      'watch schedule',
      'watchkeeping',
      'night watch',
      'night sailing',
      'overnight',
    ],
    gestes: [
      'anchoring',
      'anchor',
      'reefing',
      'reef',
      'heave to',
      'heaving to',
      'hove to',
    ],
    securite: ['man overboard', 'mob', 'insurance', 'mayday', 'dismasted'],
    suivi: ['tracking', 'share position'],
    maree_meteo: ['tide', 'tides', 'tidal', 'weather forecast', 'beaufort'],
    entretien: ['engine hours', 'maintenance log'],
  },
};

/** Minuscules, sans accents, ponctuation réduite à des espaces. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[’`]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .trim();
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile(words: readonly string[]): RegExp {
  const alts = words.map((w) =>
    w.endsWith('*')
      ? `${esc(fold(w.slice(0, -1)))}[\\p{L}\\p{N}]*`
      : esc(fold(w)),
  );
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${alts.join('|')})(?![\\p{L}\\p{N}])`,
    'u',
  );
}

type Compiled = readonly (readonly [Theme, RegExp])[];
const compileLang = (lang: ForumLang): Compiled =>
  THEMES.map((t) => [t, compile(WORDS[lang][t])] as const);
const COMPILED: Readonly<Record<ForumLang, Compiled>> = {
  fr: compileLang('fr'),
  de: compileLang('de'),
  it: compileLang('it'),
  en: compileLang('en'),
};

/** Thèmes de Bordée que le titre touche ; vide = sujet écarté. */
export function themesOf(title: string, lang: ForumLang): Theme[] {
  const t = fold(title);
  return COMPILED[lang].filter(([, re]) => re.test(t)).map(([theme]) => theme);
}
