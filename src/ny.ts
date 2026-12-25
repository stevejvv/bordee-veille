// New York : nysenate.gov refuse les robots sur ses pages de lois, mais le
// Sénat de l'État publie les mêmes textes par son service ouvert
// « Open Legislation » (legislation.nysenate.gov), avec une clé gratuite.
// Bordée a demandé la sienne le 25/12/2026 pour contact@bordee.app.
//
// La clé vient de la variable d'environnement NY_LEGISLATION_API_KEY (secret
// du dépôt bordee-veille). Ce service la veut dans l'adresse (?key=) : elle
// est donc ajoutée au tout dernier moment, ici, et jamais gardée dans une
// route, un rapport ou un message d'erreur.
//
// Une route officielle désigne un article ainsi :
//   https://legislation.nysenate.gov/api/3/laws/NAV/79-A#ny=law-text

import type { FetchLike } from './check.ts';

const API = 'https://legislation.nysenate.gov/api/3/laws';
const LAW_TEXT = '#ny=law-text';

/**
 * Loi et article d'après le chemin d'une page du Sénat :
 * /legislation/laws/NAV/79-A → { law: 'NAV', location: '79-A' }.
 */
export function nyLawRef(path: string): { law: string; location: string } | null {
  const m = /^\/legislation\/laws\/([A-Z]{3})\/([A-Za-z0-9*.-]+)\/?$/.exec(path);
  return m?.[1] && m[2] ? { law: m[1], location: m[2] } : null;
}

/** Adresse de route : le texte de cet article. */
export function nyLawUrl(law: string, location: string): string {
  return `${API}/${law}/${encodeURIComponent(location)}${LAW_TEXT}`;
}

/** Texte de l'article dans la réponse du service, ou null. */
export function nyLawText(body: unknown): string | null {
  const b = body as { success?: boolean; result?: { text?: unknown; title?: unknown } } | null;
  if (!b?.success || typeof b.result?.text !== 'string' || !b.result.text.trim()) return null;
  const title = typeof b.result.title === 'string' ? `${b.result.title}\n` : '';
  // Le service écrit les retours à la ligne en toutes lettres (« \n »).
  return title + b.result.text.replace(/\\n/g, '\n');
}

/**
 * Résout les routes « texte d'un article » de New York. Sans clé, ou si le
 * service refuse, le texte compte comme illisible, sans fausse alerte.
 */
export function nyFetch(
  fetchImpl: FetchLike,
  key: string | undefined = process.env.NY_LEGISLATION_API_KEY,
): FetchLike {
  return async (url, init) => {
    if (!url.endsWith(LAW_TEXT)) return fetchImpl(url, init);
    if (!key) return new Response('clé NY_LEGISLATION_API_KEY absente', { status: 401 });
    const base = url.slice(0, -LAW_TEXT.length);
    let res: Response;
    try {
      res = await fetchImpl(`${base}?key=${encodeURIComponent(key)}`, init);
    } catch {
      // L'erreur d'origine peut citer l'adresse, donc la clé : on ne la relaie pas.
      return new Response('service Open Legislation injoignable', { status: 502 });
    }
    if (!res.ok) {
      await res.body?.cancel();
      return new Response(null, { status: res.status });
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return new Response('réponse du service illisible', { status: 502 });
    }
    const text = nyLawText(body);
    if (!text) return new Response('pas de texte pour cet article', { status: 404 });
    return new Response(text, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  };
}
