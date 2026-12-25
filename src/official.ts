// Accès officiels des États : quand la page lue par un humain est faite en
// JavaScript ou bloque les robots, l'État publie souvent le même texte en
// données ouvertes (XML, JSON). Le robot lit alors cette version-là.
//
// La règle se déduit de l'adresse du registre : un texte ajouté plus tard
// sur le même site en profite sans rien changer ici.

import type { Decoder, RegistryText } from './check.ts';
import { decodeHtml, htmlText } from './extract.ts';
import { nyLawRef, nyLawUrl } from './ny.ts';
import { nzLatestUrl, nzWorkId } from './nz.ts';
import { tarMemberUrl } from './tar.ts';
import { zipMemberUrl } from './zip.ts';

export type Route = {
  /** Nom court, affiché dans le rapport : « API e-Gov (Japon) ». */
  via: string;
  url: string;
  /** Absent : le fichier est lu comme une page ordinaire (HTML, PDF). */
  decoder?: Decoder;
};

/**
 * XML de Hong Kong : le texte y est coupé à la ligne comme sur papier, et
 * le titre court est balisé au milieu des phrases. On recolle avant de lire.
 */
export const hongKongDecoder: Decoder = (bytes, ct) => {
  const s = utf8(bytes);
  if (!isXml(ct, s)) return null;
  return xmlText(
    s.replace(/\s+/g, ' ').replace(/<\/?(shortTitle|marker)\b[^>]*>/g, ' '),
  );
};

/** Hong Kong : un zip par tranche de chapitres, mis à jour chaque semaine. */
function hongKongZip(cap: number): string {
  const part =
    cap <= 300 ? 'cap_1_cap_300' : cap <= 600 ? 'cap_301_cap_600' : 'cap_601_cap_end';
  return `https://resource.data.one.gov.hk/doj/data/hkel_c_leg_${part}_en.zip`;
}

const ICELAND_ZIP = 'https://www.althingi.is/lagasafn/zip/nuna/allt.zip';

/**
 * Loi islandaise du recueil : on retire la ligne d'édition (« Lagasafn.
 * Íslensk lög 1. október 2026. Útgáfa 158a. »), qui change à chaque édition
 * même quand la loi ne change pas.
 */
export const icelandDecoder: Decoder = (bytes, ct) =>
  htmlText(decodeHtml(bytes, ct))
    .split('\n')
    .filter((l) => !/^\s*Lagasafn\.\s+Íslensk lög\b/.test(l))
    .join('\n');

const utf8 = (bytes: Uint8Array): string =>
  new TextDecoder('utf-8').decode(bytes);
const isXml = (ct: string | null, s: string): boolean =>
  (ct ?? '').includes('xml') || /^\s*(<\?xml|<akomaNtoso|<Dokument)/.test(s);

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const decodeEntities = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n =
        e[1] === 'x' || e[1] === 'X'
          ? parseInt(e.slice(2), 16)
          : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** Balises qui restent dans la ligne (renvois, italiques, dates…). */
const INLINE = new Set([
  'a',
  'b',
  'i',
  'u',
  'em',
  'strong',
  'span',
  'sup',
  'sub',
  'ref',
  'mref',
  'rref',
  'term',
  'def',
  'date',
  'inline',
  'abbr',
  'noteref',
  'char',
  'linje',
  'exitus',
  // eCFR : italiques, exposants, appels de note.
  'e',
  'su',
  'ftref',
]);

/**
 * XML d'un journal officiel → texte, une ligne par élément de bloc. Les
 * métadonnées (dates de production, identifiants) sont retirées : elles
 * changent sans que le texte change.
 */
export function xmlText(xml: string): string {
  const body = xml
    .replace(/<\?xml[^>]*\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    // Akoma Ntoso (Finlex) : <meta> ; LexDania (Danemark) : <Meta>.
    .replace(/<(meta|Meta)\b[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<(meta|Meta)\b[^>]*\/>/g, '');
  const withBreaks = body.replace(
    /<\/?([A-Za-z][\w:.-]*)\b[^>]*?(\/?)>/g,
    (_m, name: string, self: string) => {
      const local = (name.split(':').pop() ?? name).toLowerCase();
      if (INLINE.has(local)) return self ? '' : ' ';
      return '\n';
    },
  );
  return decodeEntities(withBreaks)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .join('\n');
}

/** XML seul, sinon null (page d'erreur HTML, par exemple). */
export const xmlDecoder: Decoder = (bytes, ct) => {
  const s = utf8(bytes);
  return isXml(ct, s) && !/^\s*<!doctype html/i.test(s) ? xmlText(s) : null;
};

/**
 * Liste Finlex des versions consolidées d'une loi (Akoma Ntoso) : on garde
 * la plus récente. « fin@20250457 » = version due à la loi 457/2025 ;
 * « fin@ » seul = version courante sans numéro, prise si c'est la seule.
 */
export const finlexDecoder: Decoder = (bytes, ct) => {
  const s = utf8(bytes);
  if (!isXml(ct, s)) return null;
  const docs = s
    .split(/(?=<akomaNtoso\b)/)
    .filter((d) => d.startsWith('<akomaNtoso'));
  let best: { rank: number; doc: string } | null = null;
  for (const doc of docs) {
    const v = /\/fin@(\d*)\/!main"/.exec(doc)?.[1];
    if (v === undefined) continue;
    const rank = v === '' ? 0 : Number(v);
    if (!best || rank > best.rank) best = { rank, doc };
  }
  return best ? xmlText(best.doc) : null;
};

type EgovNode = {
  tag: string;
  attr?: Record<string, string>;
  children?: (EgovNode | string)[];
};

/** Japon, e-Gov API v2 : l'arbre du texte (law_full_text) → une ligne par élément terminal. */
export function egovText(node: EgovNode | string): string {
  const lines: string[] = [];
  const walk = (n: EgovNode | string): void => {
    if (typeof n === 'string') {
      lines.push(n);
      return;
    }
    // Lecture des kanji (furigana) : pas du texte.
    if (n.tag === 'Rt') return;
    const kids = n.children ?? [];
    if (
      kids.every(
        (k) =>
          typeof k === 'string' ||
          k.tag === 'Ruby' ||
          k.tag === 'Sup' ||
          k.tag === 'Sub',
      )
    ) {
      const flat = (k: EgovNode | string): string =>
        typeof k === 'string'
          ? k
          : k.tag === 'Rt'
            ? ''
            : (k.children ?? []).map(flat).join('');
      lines.push(kids.map(flat).join(''));
      return;
    }
    for (const k of kids) walk(k);
  };
  walk(node);
  return lines.filter((l) => l.trim().length > 0).join('\n');
}

export const egovDecoder: Decoder = (bytes) => {
  let data: unknown;
  try {
    data = JSON.parse(utf8(bytes));
  } catch {
    return null;
  }
  const tree = (data as { law_full_text?: EgovNode }).law_full_text;
  return tree && typeof tree === 'object' ? egovText(tree) : null;
};

const escapeRe = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * États-Unis : fichier XML d'un titre entier du CFR (govinfo, données en
 * masse), dont on garde la partie ou la sous-partie du registre. eCFR
 * interdit son API aux robots ; govinfo la publie pour ça.
 */
export function ecfrDecoder(where: Record<string, string>): Decoder {
  return (bytes, ct) => {
    const s = utf8(bytes);
    if (!isXml(ct, s)) return null;
    // Un titre peut couvrir plusieurs volumes : un même chapitre apparaît
    // alors plusieurs fois. On cherche dans chacun.
    const blocks = (
      from: string,
      level: number,
      n: string,
      type: string,
    ): string[] => {
      const open = new RegExp(
        `<DIV${level} N="${escapeRe(n)}"[^>]*TYPE="${type}"[^>]*>`,
        'g',
      );
      const out: string[] = [];
      for (const m of from.matchAll(open)) {
        const end = from.indexOf(`</DIV${level}>`, m.index);
        if (end > 0) out.push(from.slice(m.index, end));
      }
      return out;
    };
    const steps: [number, string | undefined, string][] = [
      [3, where.chapter, 'CHAPTER'],
      [4, where.subchapter, 'SUBCHAP'],
      [5, where.part, 'PART'],
      [8, where.section, 'SECTION'],
    ];
    let scopes = [s];
    for (const [level, n, type] of steps) {
      if (!n) continue;
      scopes = scopes.flatMap((from) => blocks(from, level, n, type));
    }
    const scope = scopes.length === 1 ? scopes[0] : null;
    return scope ? xmlText(scope) : null;
  };
}

/** Adresse officielle à lire pour ce texte, ou null : on lit la page du registre. */
export function officialRoute(t: Pick<RegistryText, 'url'>): Route | null {
  let u: URL;
  try {
    u = new URL(t.url);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '');

  // États-Unis : https://www.ecfr.gov/current/title-33/chapter-I/subchapter-S/part-175
  // → https://www.govinfo.gov/bulkdata/ECFR/title-33/ECFR-title33.xml (partie 175)
  if (host === 'ecfr.gov') {
    const m = /^\/current\/title-(\d+)((?:\/[a-z]+-[\w.]+)*)$/.exec(path);
    if (m) {
      const where: Record<string, string> = {};
      for (const seg of (m[2] ?? '').split('/').filter(Boolean)) {
        const cut = seg.indexOf('-');
        where[seg.slice(0, cut)] = seg.slice(cut + 1);
      }
      return {
        via: 'données govinfo (États-Unis)',
        url: `https://www.govinfo.gov/bulkdata/ECFR/title-${m[1]}/ECFR-title${m[1]}.xml`,
        decoder: ecfrDecoder(where),
      };
    }
  }

  // Canada : https://laws-lois.justice.gc.ca/fra/reglements/DORS-2010-91/TexteComplet.html
  // (403 pour les robots) → XML officiel publié par Justice Canada sur GitHub
  if (host === 'laws-lois.justice.gc.ca') {
    const m = /^\/(fra|eng)\/(lois|reglements|acts|regulations)\/([\w.-]+?)(?:\/[\w.]+)?$/.exec(path);
    if (m)
      return {
        via: 'XML Justice Canada (GitHub)',
        url: `https://raw.githubusercontent.com/justicecanada/laws-lois-xml/main/${m[1]}/${m[2]}/${m[3]}.xml`,
        decoder: xmlDecoder,
      };
  }

  // Danemark : https://www.retsinformation.dk/eli/lta/2024/765 → …/xml
  if (host === 'retsinformation.dk') {
    const m = /^\/eli\/([a-z]+)\/(\d{4})\/(\d+)$/.exec(path);
    if (m)
      return {
        via: 'XML Retsinformation (Danemark)',
        url: `https://www.retsinformation.dk/eli/${m[1]}/${m[2]}/${m[3]}/xml`,
        decoder: xmlDecoder,
      };
  }

  // Finlande : https://www.finlex.fi/fi/lainsaadanto/2019/782 → données ouvertes
  if (host === 'finlex.fi') {
    const m = /^\/fi\/lainsaadanto\/(\d{4})\/(\d+)$/.exec(path);
    if (m)
      return {
        via: 'données ouvertes Finlex (Finlande)',
        url: `https://opendata.finlex.fi/finlex/avoindata/v1/akn/fi/act/statute-consolidated/${m[1]}/${m[2]}`,
        decoder: finlexDecoder,
      };
  }

  // Japon : https://laws.e-gov.go.jp/law/308AC0000000011 → API v2
  if (host === 'laws.e-gov.go.jp') {
    const m = /^\/law\/([0-9A-Z]+)$/.exec(path);
    if (m)
      return {
        via: 'API e-Gov (Japon)',
        url: `https://laws.e-gov.go.jp/api/2/law_data/${m[1]}`,
        decoder: egovDecoder,
      };
  }

  // Hong Kong : https://www.elegislation.gov.hk/hk/cap548D!en (robots.txt
  // l'interdit) → zip de data.gov.hk, fichier cap_548D_en_c\cap_548D_<date>_en_c.xml
  if (host === 'elegislation.gov.hk') {
    const m = /^\/hk\/cap(\d+)([A-Z]{0,2})!en$/.exec(path);
    if (m)
      return {
        via: 'données ouvertes DATA.GOV.HK (Hong Kong)',
        url: zipMemberUrl(
          hongKongZip(Number(m[1])),
          new RegExp(`^cap_${m[1]}${m[2]}_en_c[\\\\/]cap_${m[1]}${m[2]}_\\d+_en_c\\.xml$`),
          'application/xml',
        ),
        decoder: hongKongDecoder,
      };
  }

  // Islande : lois consolidées, https://www.althingi.is/lagas/nuna/2021066.html
  // ou loi publiée au journal officiel, https://adverts.stjornartidindi.is/A_nr_66_2021.pdf
  // (403 pour les robots) → recueil des lois en zip de l'Althingi, 2021066.html
  if (host === 'althingi.is' || host === 'adverts.stjornartidindi.is') {
    const m =
      /^\/lagas\/nuna\/(\d{7})\.html$/.exec(path) ??
      /^\/A_nr_(\d+)_(\d{4})\.pdf$/.exec(path);
    if (m) {
      const id = m[2] ? `${m[2]}${m[1]!.padStart(3, '0')}` : m[1]!;
      return {
        via: 'recueil des lois en zip (Althingi, Islande)',
        url: zipMemberUrl(ICELAND_ZIP, new RegExp(`^${id}\\.html$`), 'text/html; charset=iso-8859-1'),
        decoder: icelandDecoder,
      };
    }
  }

  // New York : https://www.nysenate.gov/legislation/laws/NAV/79-A (robots
  // refusés) → service ouvert du Sénat, avec la clé de Bordée
  if (host === 'nysenate.gov') {
    const ref = nyLawRef(path);
    if (ref)
      return {
        via: 'Open Legislation (Sénat de l’État de New York)',
        url: nyLawUrl(ref.law, ref.location),
      };
  }

  // Nouvelle-Zélande : https://www.legislation.govt.nz/act/public/1994/104/en/latest/
  // (JavaScript + test anti-robot) → API du PCO avec la clé de Bordée, puis
  // XML officiel de la dernière version
  if (host === 'legislation.govt.nz') {
    const id = nzWorkId(path);
    if (id)
      return {
        via: 'API legislation.govt.nz (Nouvelle-Zélande)',
        url: nzLatestUrl(id),
        decoder: xmlDecoder,
      };
  }

  // Norvège : https://lovdata.no/dokument/NL/lov/1998-06-26-47 ou
  // …/SF/forskrift/1995-05-08-409 (robots.txt l'interdit) → jeux de données
  // gratuits de Lovdata (accord écrit du 16/12/2026), fichiers
  // nl/nl-19980626-047.xml et sf/sf-19950508-0409.xml
  if (host === 'lovdata.no') {
    const m = /^\/dokument\/(NL\/lov|SF\/forskrift)\/(\d{4})-(\d{2})-(\d{2})-(\d+)$/.exec(path);
    if (m) {
      const lov = m[1] === 'NL/lov';
      const kind = lov ? 'nl' : 'sf';
      const num = m[5]!.padStart(lov ? 3 : 4, '0');
      return {
        via: 'données ouvertes Lovdata (Norvège)',
        url: tarMemberUrl(
          `https://api.lovdata.no/v1/publicData/get/${lov ? 'gjeldende-lover' : 'gjeldende-sentrale-forskrifter'}.tar.bz2`,
          `${kind}/${kind}-${m[2]}${m[3]}${m[4]}-${num}.xml`,
          'text/html; charset=utf-8',
        ),
      };
    }
  }

  return null;
}
