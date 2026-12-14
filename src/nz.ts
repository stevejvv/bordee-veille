// Nouvelle-Zélande : depuis le nouveau legislation.govt.nz, les pages
// demandent JavaScript et un test anti-robot. Le Parliamentary Counsel
// Office a donné à Bordée une clé pour son API (14/12/2026). Avec cette clé,
// le robot demande la dernière version d'un texte à l'API, puis lit le XML
// officiel de cette version.
//
// La clé vient de la variable d'environnement NZ_LEGISLATION_API_KEY (secret
// du dépôt bordee-veille). Elle part seulement dans l'en-tête X-Api-Key,
// jamais dans une adresse : elle ne peut donc pas finir dans un rapport.
//
// Une route officielle désigne la dernière version ainsi :
//   https://api.legislation.govt.nz/v0/works/<work_id>/versions/?sort=desc#nz=latest-xml

import type { FetchLike } from './check.ts';

const API = 'https://api.legislation.govt.nz';
const LATEST_XML = '#nz=latest-xml';
const NZ_HOSTS: ReadonlySet<string> = new Set([
  'api.legislation.govt.nz',
  'legislation.govt.nz',
  'www.legislation.govt.nz',
]);

/**
 * Identifiant d'œuvre de l'API, d'après le chemin d'une page :
 * /act/public/1994/104/en/latest/ → act_public_1994_104.
 */
export function nzWorkId(path: string): string | null {
  const m = /^\/(act|bill|secondary-legislation)\/([a-z-]+)\/(\d{4})\/(\d+)(?:\/|$)/.exec(path);
  return m ? `${m[1]}_${m[2]}_${m[3]}_${m[4]}` : null;
}

/** Adresse de route : la dernière version de cette œuvre, en XML. */
export function nzLatestUrl(workId: string): string {
  return `${API}/v0/works/${workId}/versions/?sort=desc${LATEST_XML}`;
}

type Version = { version_id?: string; formats?: { type?: string; url?: string }[] };

/** Adresse du XML de la version la plus récente, ou null. */
export function latestXmlUrl(body: unknown): string | null {
  const results = (body as { results?: Version[] } | null)?.results;
  const latest = Array.isArray(results) ? results[0] : undefined;
  const xml = latest?.formats?.find(
    (f) => /xml/i.test(f.type ?? '') || /\.xml(?:$|\?)/i.test(f.url ?? ''),
  );
  return xml?.url ?? null;
}

/**
 * Ajoute la clé aux requêtes vers legislation.govt.nz et résout les routes
 * « dernière version en XML ». Sans clé, ces routes répondent 401 : le texte
 * compte comme illisible, sans fausse alerte.
 */
export function nzFetch(
  fetchImpl: FetchLike,
  key: string | undefined = process.env.NZ_LEGISLATION_API_KEY,
): FetchLike {
  const withKey = (url: string, init: RequestInit): RequestInit => {
    if (!key || !NZ_HOSTS.has(new URL(url).hostname)) return init;
    return {
      ...init,
      headers: { ...(init.headers as Record<string, string>), 'X-Api-Key': key },
    };
  };

  return async (url, init) => {
    if (!url.endsWith(LATEST_XML)) return fetchImpl(url, withKey(url, init));
    if (!key) return new Response('clé NZ_LEGISLATION_API_KEY absente', { status: 401 });
    const listUrl = url.slice(0, -LATEST_XML.length);
    const list = await fetchImpl(listUrl, withKey(listUrl, init));
    if (!list.ok) {
      await list.body?.cancel();
      return new Response(null, { status: list.status });
    }
    let body: unknown;
    try {
      body = await list.json();
    } catch {
      return new Response('réponse de l’API illisible', { status: 502 });
    }
    const xmlUrl = latestXmlUrl(body);
    if (!xmlUrl) return new Response('pas de XML pour la dernière version', { status: 404 });
    const xml = await fetchImpl(xmlUrl, withKey(xmlUrl, init));
    if (!xml.ok) {
      await xml.body?.cancel();
      return new Response(null, { status: xml.status });
    }
    return new Response(await xml.arrayBuffer(), {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    });
  };
}
