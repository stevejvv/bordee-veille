// Contrôle d'un texte : téléchargement poli, lecture, classement en
// lu / lien mort / illisible / erreur passagère.

import { createHash } from 'node:crypto';

import {
  decodeHtml,
  htmlText,
  kindOf,
  looksBlocked,
  MIN_TEXT,
  normalize,
  pdfText,
} from './extract.ts';
import { ALLOW_ALL, parseRobots, type Robots } from './robots.ts';

export const USER_AGENT =
  'BordeeVeille/1.0 (+https://bordee.app; contact@bordee.app)';
export const ROBOT_TOKEN = 'bordeeveille';
/** Délai minimal entre deux requêtes vers un même site. */
export const HOST_DELAY_MS = 3_000;
export const TIMEOUT_MS = 45_000;
/** Nouvelles tentatives après une panne passagère. */
export const RETRIES = 2;
export const MAX_BYTES = 40 * 1024 * 1024;

export type RegistryText = {
  id: string;
  flag: string;
  title: string;
  url: string;
  fiche?: string;
  version?: string;
  alternates: string[];
};

export type Outcome =
  | {
      kind: 'read';
      status: number;
      hash: string;
      text: string;
      format: 'pdf' | 'html' | 'text';
    }
  | { kind: 'dead'; status: number | null; reason: string }
  | { kind: 'unreadable'; status: number | null; reason: string }
  | { kind: 'error'; status: number | null; reason: string };

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

async function readCapped(res: Response): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

const errMessage = (e: unknown): string => {
  if (e instanceof Error) {
    const cause = (e as Error & { cause?: { code?: string } }).cause;
    return cause?.code ? `${e.message} (${cause.code})` : e.message;
  }
  return String(e);
};
const isDnsFailure = (e: unknown): boolean =>
  /ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/.test(errMessage(e));

/** Un site : requêtes en file, avec un délai entre elles et son robots.txt. */
export type Site = {
  origin: string;
  robots: Robots | null;
  delayMs: number;
  last: number;
};

export function createSite(origin: string): Site {
  return { origin, robots: null, delayMs: HOST_DELAY_MS, last: 0 };
}

async function politeFetch(
  site: Site,
  url: string,
  fetchImpl: FetchLike,
): Promise<Response> {
  const api = publishedApiRule(url);
  const delay = Math.max(site.delayMs, api?.delayMs ?? 0);
  const wait = site.last + delay - Date.now();
  if (wait > 0) await sleep(wait);
  try {
    return await fetchImpl(url, {
      headers: {
        'User-Agent': api?.userAgent ?? USER_AGENT,
        Accept:
          'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.5',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } finally {
    site.last = Date.now();
  }
}

async function robotsOf(site: Site, fetchImpl: FetchLike): Promise<Robots> {
  if (site.robots) return site.robots;
  let robots = ALLOW_ALL;
  try {
    const res = await politeFetch(site, `${site.origin}/robots.txt`, fetchImpl);
    // 4xx : pas de robots.txt, tout est permis. 5xx : on lit quand même
    // (une page par semaine), sans règle connue.
    if (
      res.ok &&
      (res.headers.get('content-type') ?? '').includes('text/plain')
    ) {
      robots = parseRobots(await res.text(), ROBOT_TOKEN);
    } else {
      await res.body?.cancel();
    }
  } catch {
    // robots.txt injoignable : même règle qu'un 5xx, la page dira si le site répond.
    robots = ALLOW_ALL;
  }
  if (robots.crawlDelaySeconds !== null)
    site.delayMs = Math.max(
      HOST_DELAY_MS,
      Math.min(30_000, robots.crawlDelaySeconds * 1000),
    );
  site.robots = robots;
  return robots;
}

/**
 * Lecture d'un format propre à une source (XML d'un journal officiel, JSON
 * d'une API) : rend le texte brut, ou null si ce n'est pas le format attendu.
 */
export type Decoder = (
  bytes: Uint8Array,
  contentType: string | null,
) => string | null;

async function attempt(
  site: Site,
  url: string,
  fetchImpl: FetchLike,
  decoder?: Decoder,
): Promise<Outcome> {
  let res: Response;
  try {
    res = await politeFetch(site, url, fetchImpl);
  } catch (e) {
    // Certificat invalide : on ne passe pas outre, le site reste non surveillé.
    if (/CERT|SSL|TLS/i.test(errMessage(e)))
      return {
        kind: 'unreadable',
        status: null,
        reason: `certificat du site refusé : ${errMessage(e)}`,
      };
    if (isDnsFailure(e))
      return {
        kind: 'dead',
        status: null,
        reason: `site introuvable : ${errMessage(e)}`,
      };
    return { kind: 'error', status: null, reason: errMessage(e) };
  }
  const status = res.status;
  if (status === 404 || status === 410) {
    await res.body?.cancel();
    return { kind: 'dead', status, reason: `HTTP ${status}` };
  }
  if ([401, 403, 406, 429, 451].includes(status)) {
    await res.body?.cancel();
    return {
      kind: 'unreadable',
      status,
      reason: `le site refuse les robots (HTTP ${status})`,
    };
  }
  if (status >= 500) {
    await res.body?.cancel();
    return { kind: 'error', status, reason: `HTTP ${status}` };
  }
  if (status >= 400) {
    await res.body?.cancel();
    return { kind: 'dead', status, reason: `HTTP ${status}` };
  }
  const bytes = await readCapped(res);
  if (!bytes)
    return { kind: 'unreadable', status, reason: 'fichier trop gros' };
  const ct = res.headers.get('content-type');
  if (decoder) {
    let raw: string | null;
    try {
      raw = decoder(bytes, ct);
    } catch (e) {
      return {
        kind: 'unreadable',
        status,
        reason: `lecture impossible : ${errMessage(e)}`,
      };
    }
    if (raw === null)
      return {
        kind: 'unreadable',
        status,
        reason: `réponse inattendue de l’accès officiel (${ct ?? 'inconnu'})`,
      };
    const text = normalize(raw);
    if (text.length < MIN_TEXT)
      return { kind: 'unreadable', status, reason: 'texte presque vide' };
    return { kind: 'read', status, hash: sha256(text), text, format: 'text' };
  }
  const format = kindOf(ct, bytes, res.url || url);
  let raw: string;
  let html: string | null = null;
  try {
    if (format === 'pdf') raw = await pdfText(bytes.slice()); // pdf.js vide le tableau qu'on lui donne
    else if (format === 'html') {
      html = decodeHtml(bytes, ct);
      raw = htmlText(html);
    } else if (format === 'text') raw = decodeHtml(bytes, ct);
    else if (isOfficeDocument(ct, res.url || url))
      return fileFingerprint(status, bytes, 'document bureautique');
    else
      return {
        kind: 'unreadable',
        status,
        reason: `format non lu (${ct ?? 'inconnu'})`,
      };
  } catch (e) {
    return {
      kind: 'unreadable',
      status,
      reason: `lecture impossible : ${errMessage(e)}`,
    };
  }
  let text = normalize(raw);
  // Page entière dans un <form> (sites ASP.NET, comme le RIS autrichien) :
  // sans ce formulaire il ne restait rien. Seulement pour une page qui
  // sinon serait illisible, pour ne pas changer l'empreinte des autres.
  if (html !== null && text.length < MIN_TEXT) {
    const kept = normalize(htmlText(html, { keepForms: true }));
    if (kept.length >= MIN_TEXT) text = kept;
  }
  if (looksBlocked(text))
    return {
      kind: 'unreadable',
      status,
      reason: 'page anti-robot ou JavaScript obligatoire',
    };
  if (text.length < MIN_TEXT) {
    // PDF scanné : pas de texte, mais le fichier lui-même est surveillé.
    if (format === 'pdf') return fileFingerprint(status, bytes, 'PDF scanné');
    return {
      kind: 'unreadable',
      status,
      reason: 'page presque vide (JavaScript ?)',
    };
  }
  return { kind: 'read', status, hash: sha256(text), text, format };
}

/** .doc, .docx, .odt, .rtf : publiés tels quels par certaines administrations. */
function isOfficeDocument(ct: string | null, url: string): boolean {
  const c = (ct ?? '').toLowerCase();
  return (
    /msword|officedocument|opendocument|rtf/.test(c) ||
    /\.(docx?|odt|rtf)($|\?)/i.test(url)
  );
}

/**
 * Fichier sans texte lisible (PDF scanné, document bureautique) : le robot
 * en garde l'empreinte. Si l'administration publie un autre fichier à la
 * même adresse, l'empreinte change et une alerte demande de le relire à la
 * main. Jamais de fausse alerte : le même fichier donne la même empreinte.
 */
export function fileFingerprint(
  status: number,
  bytes: Uint8Array,
  kind: string,
): Outcome {
  const digest = createHash('sha256').update(bytes).digest('hex');
  const text = `Fichier sans texte lisible (${kind}), surveillé par son empreinte. À relire à la main s'il change.\nEmpreinte du fichier : ${digest}\nTaille : ${bytes.length} octets`;
  return { kind: 'read', status, hash: sha256(text), text, format: 'text' };
}

export type PageOutcome =
  | { kind: 'read'; status: number; html: string }
  | {
      kind: 'dead' | 'unreadable' | 'error';
      status: number | null;
      reason: string;
    };

/**
 * Lit une page HTML (liste de sujets d'un forum) avec la même politesse que
 * les textes : robots.txt respecté, délai par site, aucun contournement d'une
 * page anti-robot.
 */
export async function fetchPage(
  site: Site,
  url: string,
  fetchImpl: FetchLike = fetch,
): Promise<PageOutcome> {
  const robots = await robotsOf(site, fetchImpl);
  const u = new URL(url);
  if (!robots.allowed(u.pathname + u.search))
    return {
      kind: 'unreadable',
      status: null,
      reason: 'interdit par robots.txt',
    };
  let res: Response;
  try {
    res = await politeFetch(site, url, fetchImpl);
  } catch (e) {
    if (isDnsFailure(e))
      return {
        kind: 'dead',
        status: null,
        reason: `site introuvable : ${errMessage(e)}`,
      };
    return { kind: 'error', status: null, reason: errMessage(e) };
  }
  const status = res.status;
  if (status === 404 || status === 410) {
    await res.body?.cancel();
    return { kind: 'dead', status, reason: `HTTP ${status}` };
  }
  if ([401, 403, 406, 429, 451].includes(status)) {
    await res.body?.cancel();
    return {
      kind: 'unreadable',
      status,
      reason: `le site refuse les robots (HTTP ${status})`,
    };
  }
  if (status >= 400) {
    await res.body?.cancel();
    return { kind: 'error', status, reason: `HTTP ${status}` };
  }
  const bytes = await readCapped(res);
  if (!bytes) return { kind: 'unreadable', status, reason: 'page trop grosse' };
  const ct = res.headers.get('content-type');
  if (kindOf(ct, bytes, res.url || url) !== 'html')
    return {
      kind: 'unreadable',
      status,
      reason: `format non lu (${ct ?? 'inconnu'})`,
    };
  const html = decodeHtml(bytes, ct);
  if (looksBlocked(normalize(htmlText(html))))
    return {
      kind: 'unreadable',
      status,
      reason: 'page anti-robot ou JavaScript obligatoire',
    };
  return { kind: 'read', status, html };
}

/** Contrôle un texte ; une seconde tentative après une erreur passagère. */
export async function checkText(
  site: Site,
  t: RegistryText,
  fetchImpl: FetchLike = fetch,
): Promise<Outcome> {
  return checkUrl(site, t.url, fetchImpl);
}

/**
 * Adresses qu'un site nous a autorisé PAR ÉCRIT à lire, alors que son
 * robots.txt interdit tout aux robots. Seulement sur accord écrit du site,
 * daté et gardé ; jamais pour passer un refus.
 */
const WRITTEN_PERMISSIONS: readonly { prefix: string; note: string }[] = [
  {
    // Lovdata, Ståle Hoberg, mail du 16/12/2026 à contact@bordee.app :
    // « utilisez les jeux de données, un appel curl par jour convient ».
    prefix: 'https://api.lovdata.no/v1/publicData/get/',
    note: 'Lovdata, accord écrit du 16/12/2026',
  },
];

export function writtenPermission(u: URL): boolean {
  const href = u.origin + u.pathname;
  return WRITTEN_PERMISSIONS.some((p) => href.startsWith(p.prefix));
}

/**
 * Services de données ouvertes dont la notice officielle demande aux
 * programmes de s'annoncer sous un nom imposé, alors que le robots.txt du
 * site interdit tout aux robots ordinaires. On suit la notice à la lettre :
 * seulement les adresses qu'elle décrit, avec le nom qu'elle impose.
 * Jamais pour passer un refus : sans notice publique, pas d'entrée ici.
 */
const PUBLISHED_API_RULES: readonly {
  prefix: string;
  userAgent: string;
  delayMs: number;
  note: string;
}[] = [
  {
    // Rada d'Ukraine, notice lue le 25/12/2026 :
    // https://data.rada.gov.ua/open/main/api/page3 — accès ouvert à tous sans
    // inscription, en-tête « User-Agent: OpenData » obligatoire, 60 requêtes
    // par minute au plus. On reste très en dessous : une requête toutes les 7 s.
    prefix: 'https://data.rada.gov.ua/laws/',
    userAgent: 'OpenData',
    delayMs: 7_000,
    note: 'Rada, notice du service de données ouvertes',
  },
];

export function publishedApiRule(
  url: string | URL,
): { userAgent: string; delayMs: number } | null {
  const u = typeof url === 'string' ? new URL(url) : url;
  const href = u.origin + u.pathname;
  return PUBLISHED_API_RULES.find((p) => href.startsWith(p.prefix)) ?? null;
}

/** Lit une adresse : robots.txt, puis jusqu'à trois tentatives espacées. */
export async function checkUrl(
  site: Site,
  url: string,
  fetchImpl: FetchLike = fetch,
  decoder?: Decoder,
): Promise<Outcome> {
  const u = new URL(url);
  const robots =
    writtenPermission(u) || publishedApiRule(u)
      ? ALLOW_ALL
      : await robotsOf(site, fetchImpl);
  if (!robots.allowed(u.pathname + u.search))
    return {
      kind: 'unreadable',
      status: null,
      reason: 'interdit par robots.txt',
    };
  let out = await attempt(site, url, fetchImpl, decoder);
  // Panne passagère (5xx, délai dépassé) : deux nouvelles tentatives, espacées.
  for (let i = 1; i <= RETRIES && out.kind === 'error'; i++) {
    await sleep(site.delayMs * 10 * i);
    out = await attempt(site, url, fetchImpl, decoder);
  }
  return out;
}
