// Forums lus par la veille des forums (canal C, lot F1) : les cinq pilotes.
//
// Lecture seule, pages publiques, aucun compte. Pour chaque forum : les pages
// de liste à lire, et la forme de l'adresse d'un sujet. Le titre d'un sujet
// est le texte de son lien. On ne garde jamais un pseudo.

export type ForumLang = 'fr' | 'de' | 'it' | 'en';

export type ForumSource = {
  /** Clé stable (base, admin). */
  key: string;
  name: string;
  /** Page d'accueil, montrée dans l'admin. */
  url: string;
  lang: ForumLang;
  /** Pavillons que ce forum éclaire (catalogue des sources). */
  flags: string[];
  /** Pages de liste de sujets à lire à chaque passage. */
  listings: string[];
  /** Chemin d'un sujet (sans domaine, sans paramètres). */
  thread: RegExp;
  /** Textes de lien qui ne sont pas un titre (« Dernier message », auteur…). */
  skipTitle?: RegExp;
  /** Préfixe à retirer d'un titre (« Re: »). */
  stripTitle?: RegExp;
};

export const FORUMS: readonly ForumSource[] = [
  {
    key: 'hisse-et-oh',
    name: 'Hisse et Oh',
    url: 'https://www.hisse-et-oh.com/',
    lang: 'fr',
    flags: ['FR', 'BE', 'CH', 'LU', 'CA'],
    listings: [
      'https://www.hisse-et-oh.com/',
      'https://apps.hisse-et-oh.com/tags/reglementation',
    ],
    thread: /^\/(sailing|motor|tavern)\/[a-z0-9-]+$/,
  },
  {
    key: 'sail-the-world',
    name: 'Sail The World',
    url: 'https://stw.fr/forum',
    lang: 'fr',
    flags: ['FR'],
    listings: [
      'https://stw.fr/forum',
      'https://stw.fr/fr/forums/securite-en-haute-mer',
    ],
    // Pas les petites annonces.
    thread:
      /^\/fr\/forums\/(?!puces-nautiques\/|ventes-achats-bateaux\/|bourse-aux-equipiers\/)[a-z0-9-]+\/[a-z0-9-]+$/,
    // « par <pseudo> » : jamais gardé. Titres coupés (« … ») : la version entière suit.
    skipTitle: /^par\s|(\.\.\.|…)$/i,
  },
  {
    key: 'pneuboat',
    name: 'Pneuboat',
    url: 'https://my.pneuboat.com/forum/index',
    lang: 'fr',
    flags: ['FR'],
    listings: [
      'https://my.pneuboat.com/forum/13-armement-securite-administratif-legislation',
    ],
    thread:
      /^\/13-armement-securite-administratif-legislation\/\d+-[a-z0-9-]+$/,
    skipTitle: /^dernier message$/i,
    stripTitle: /^re\s*:\s*/i,
  },
  {
    key: 'segeln-forum',
    name: 'Segeln-Forum.de',
    url: 'https://www.segeln-forum.de/',
    lang: 'de',
    flags: ['DE', 'AT', 'CH', 'LU'],
    listings: [
      'https://www.segeln-forum.de/board/43-regeln-gesetze/',
      'https://www.segeln-forum.de/board/1-segeln/',
    ],
    thread: /^\/thread\/\d+-[^/]+\/$/,
  },
  {
    key: 'amici-della-vela',
    name: 'Amici della Vela',
    url: 'https://forum.amicidellavela.it/',
    lang: 'it',
    flags: ['IT'],
    listings: ['https://forum.amicidellavela.it/Forum-sicurezza-a-bordo'],
    thread: /^\/Thread-[^/]+$/,
    skipTitle: /^ultimo messaggio$/i,
  },
];
