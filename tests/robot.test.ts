import { describe, expect, it } from 'vitest';

import {
  checkText,
  createSite,
  type FetchLike,
  type RegistryText,
  sha256,
} from '../src/check.ts';
import {
  htmlText,
  kindOf,
  looksBlocked,
  MAX_TEXT,
  normalize,
} from '../src/extract.ts';
import { batches, type IngestCheck } from '../src/ingest.ts';
import { bySite, loadRegistry, selectTexts, toIngest } from '../src/main.ts';
import { renderSummary } from '../src/report.ts';
import { parseRobots } from '../src/robots.ts';

const text = (over: Partial<RegistryText> = {}): RegistryText => ({
  id: 'ch-yachts',
  flag: 'CH',
  title: 'Ordonnance sur les yachts',
  url: 'https://example.ch/loi',
  fiche: 'docs/normes/suisse.md',
  version: '',
  alternates: [],
  ...over,
});

const LONG = Array.from(
  { length: 40 },
  (_, i) =>
    `<p>Article ${i} : le chef de bord tient un journal de bord à jour.</p>`,
).join('');

/** Faux serveur : une réponse par chemin ; le délai entre requêtes est mis à 0. */
function fakeFetch(routes: Record<string, () => Response>): {
  fetch: FetchLike;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (url) => {
      calls.push(url);
      const path = new URL(url).pathname;
      const route = routes[path];
      if (!route) return new Response('absent', { status: 404 });
      return route();
    },
  };
}
const quickSite = (origin = 'https://example.ch') => ({
  ...createSite(origin),
  delayMs: 0,
});
const html = (body: string, status = 200): Response =>
  new Response(`<html><body>${body}</body></html>`, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

describe('robots.txt', () => {
  const txt = [
    'User-agent: *',
    'Disallow: /prive/',
    'Allow: /prive/public',
    'Crawl-delay: 10',
    '',
    'User-agent: bordeeveille',
    'Disallow: /robots-only',
  ].join('\n');

  it('notre groupe gagne sur « * »', () => {
    const r = parseRobots(txt, 'bordeeveille');
    expect(r.allowed('/prive/x')).toBe(true);
    expect(r.allowed('/robots-only/a')).toBe(false);
    expect(r.crawlDelaySeconds).toBeNull();
  });

  it('« * » : la règle la plus longue gagne, jokers et fin de chemin', () => {
    const r = parseRobots(txt, 'autre');
    expect(r.allowed('/prive/x')).toBe(false);
    expect(r.allowed('/prive/public/a')).toBe(true);
    expect(r.crawlDelaySeconds).toBe(10);
    const w = parseRobots('User-agent: *\nDisallow: /*.pdf$\nDisallow:', 'x');
    expect(w.allowed('/a/b.pdf')).toBe(false);
    expect(w.allowed('/a/b.pdf?x=1')).toBe(true);
  });

  it('fichier vide : tout est permis', () => {
    expect(parseRobots('', 'x').allowed('/')).toBe(true);
  });
});

describe('extraction et normalisation', () => {
  it('garde le contenu principal, retire menus, scripts et pied de page', () => {
    const page = `<html><head><script>var x = 1;</script><style>p{}</style></head><body>
      <nav>Accueil · Lois</nav><header>Bandeau</header>
      <main><h1>Loi sur la navigation</h1>${LONG}</main>
      <footer>Mentions légales</footer></body></html>`;
    const t = normalize(htmlText(page));
    expect(t.startsWith('Loi sur la navigation\nArticle 0')).toBe(true);
    expect(t).not.toMatch(/Accueil|Bandeau|Mentions|var x/);
  });

  it('espaces, tirets conditionnels et dates de mise à jour de la page ne comptent pas', () => {
    const a = normalize(
      'Article 1 :  le chef­de bord\n\nDernière mise à jour : 12/03/2026\n2026-11-02 10:00',
    );
    const b = normalize('Article 1 : le chefde bord\nLast updated 4 May 2027');
    expect(a).toBe('Article 1 : le chefde bord');
    expect(sha256(a)).toBe(sha256(b));
  });

  it('caractères de contrôle et demi-caractères isolés retirés (PDF)', () => {
    const t = normalize('Arti\u0000cle 1\u0007 : 游艇\ud800 检验\u0085 😀');
    expect(t).toBe('Article 1 : 游艇 检验 😀');
    expect(JSON.stringify(t)).not.toMatch(/\\u/);
  });

  it('une longue ligne (PDF) est coupée en phrases', () => {
    const t = normalize(`${'Phrase un est assez longue. '.repeat(20)}Fin.`);
    expect(t.split('\n').length).toBeGreaterThan(10);
  });

  it('texte borné à la taille de la base', () => {
    expect(normalize('ligne\n'.repeat(500_000)).length).toBeLessThanOrEqual(
      MAX_TEXT,
    );
  });

  it('format : PDF par signature, HTML par en-tête', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7 ...');
    expect(kindOf('application/octet-stream', pdf, 'https://x/a')).toBe('pdf');
    expect(kindOf('text/html', new Uint8Array(), 'https://x/a')).toBe('html');
    expect(kindOf('image/png', new Uint8Array(), 'https://x/a')).toBe('other');
  });

  it('pages anti-robot ou JavaScript seulement', () => {
    expect(
      looksBlocked(
        "Merci d'avoir rejoint le site du droit fédéral; celui-ci n'est disponible qu'avec un navigateur supportant javascript.",
      ),
    ).toBe(true);
    expect(looksBlocked('Just a moment... Checking your browser')).toBe(true);
    expect(looksBlocked('Article 1 : le chef de bord tient un journal.')).toBe(
      false,
    );
  });
});

describe('contrôle d’un texte', () => {
  it('page lue : empreinte du texte normalisé', async () => {
    const f = fakeFetch({ '/loi': () => html(`<main>${LONG}</main>`) });
    const o = await checkText(quickSite(), text(), f.fetch);
    expect(o.kind).toBe('read');
    if (o.kind === 'read') {
      expect(o.hash).toBe(sha256(o.text));
      expect(o.format).toBe('html');
    }
    expect(f.calls).toEqual([
      'https://example.ch/robots.txt',
      'https://example.ch/loi',
    ]);
  });

  it('404 : lien mort ; 403 : site illisible ; page vide : illisible', async () => {
    expect(
      (
        await checkText(
          quickSite(),
          text({ url: 'https://example.ch/disparu' }),
          fakeFetch({}).fetch,
        )
      ).kind,
    ).toBe('dead');
    const f = fakeFetch({
      '/loi': () => html('refus', 403),
      '/vide': () => html('<div id="app"></div>'),
    });
    expect(await checkText(quickSite(), text(), f.fetch)).toMatchObject({
      kind: 'unreadable',
      status: 403,
    });
    expect(
      (
        await checkText(
          quickSite(),
          text({ url: 'https://example.ch/vide' }),
          f.fetch,
        )
      ).kind,
    ).toBe('unreadable');
  });

  it('robots.txt qui interdit : non lu, aucune requête vers la page', async () => {
    const f = fakeFetch({
      '/robots.txt': () =>
        new Response('User-agent: *\nDisallow: /', {
          headers: { 'content-type': 'text/plain' },
        }),
      '/loi': () => html(`<main>${LONG}</main>`),
    });
    expect(await checkText(quickSite(), text(), f.fetch)).toMatchObject({
      kind: 'unreadable',
      reason: 'interdit par robots.txt',
    });
    expect(f.calls).toEqual(['https://example.ch/robots.txt']);
  });

  it('erreur passagère : une seconde tentative, puis « erreur »', async () => {
    let n = 0;
    const f = fakeFetch({
      '/loi': () => {
        n++;
        return n === 1
          ? new Response('panne', { status: 503 })
          : html(`<main>${LONG}</main>`);
      },
    });
    expect((await checkText(quickSite(), text(), f.fetch)).kind).toBe('read');
    const down = fakeFetch({
      '/loi': () => new Response('panne', { status: 502 }),
    });
    expect((await checkText(quickSite(), text(), down.fetch)).kind).toBe(
      'error',
    );
  });

  it('robots.txt lu une fois par site', async () => {
    const f = fakeFetch({
      '/a': () => html(`<main>${LONG}</main>`),
      '/b': () => html(`<main>${LONG}</main>`),
    });
    const site = quickSite();
    await checkText(site, text({ url: 'https://example.ch/a' }), f.fetch);
    await checkText(site, text({ url: 'https://example.ch/b' }), f.fetch);
    expect(f.calls.filter((c) => c.endsWith('/robots.txt'))).toHaveLength(1);
  });
});

describe('envoi à veille_ingest', () => {
  it('texte omis quand l’empreinte égale la référence ; erreur passagère non envoyée', () => {
    const read = {
      kind: 'read' as const,
      status: 200,
      hash: 'a'.repeat(64),
      text: 'x',
      format: 'html' as const,
    };
    expect(
      toIngest(text(), read, {
        id: 'ch-yachts',
        ref_hash: 'a'.repeat(64),
        state: 'ok',
      }),
    ).not.toHaveProperty('text');
    expect(
      toIngest(text(), read, {
        id: 'ch-yachts',
        ref_hash: 'b'.repeat(64),
        state: 'ok',
      }),
    ).toHaveProperty('text', 'x');
    expect(toIngest(text(), read, undefined)).toHaveProperty('text', 'x');
    expect(
      toIngest(text(), { kind: 'error', status: 503, reason: 'x' }, undefined),
    ).toBeNull();
    expect(
      toIngest(text(), { kind: 'dead', status: 404, reason: 'x' }, undefined),
    ).toMatchObject({ outcome: 'dead', http_status: 404 });
  });

  it('lots de 25 contrôles au plus, et un gros texte seul', () => {
    const small = (i: number): IngestCheck => ({
      id: `t-${i}`,
      flag: 'CH',
      title: 't',
      url: 'https://x',
      outcome: 'dead',
      http_status: 404,
    });
    expect(
      batches(Array.from({ length: 60 }, (_, i) => small(i))).map(
        (b) => b.length,
      ),
    ).toEqual([25, 25, 10]);
    const big: IngestCheck = {
      ...small(99),
      outcome: 'read',
      hash: 'a'.repeat(64),
      text: 'x'.repeat(1_500_000),
    };
    expect(batches([small(1), big, small(2)]).map((b) => b.length)).toEqual([
      1, 1, 1,
    ]);
  });

  it('regroupement par site et sélection --only', () => {
    const all = [
      text(),
      text({ id: 'ch-b', url: 'https://example.ch/b' }),
      text({ id: 'fr-a', flag: 'FR', url: 'https://ex.fr/a' }),
    ];
    expect([...bySite(all).keys()]).toEqual([
      'https://example.ch',
      'https://ex.fr',
    ]);
    expect(selectTexts(all, 'FR').map((t) => t.id)).toEqual(['fr-a']);
    expect(selectTexts(all, 'ch-b,fr-a').map((t) => t.id)).toEqual([
      'ch-b',
      'fr-a',
    ]);
  });

  it('résumé lisible', () => {
    const s = renderSummary(
      [
        {
          id: 'a',
          flag: 'CH',
          title: 'A',
          url: 'u',
          outcome: 'read',
          status: 200,
          reason: 'pdf',
          chars: 10,
        },
        {
          id: 'b',
          flag: 'PT',
          title: 'B | x',
          url: 'u',
          outcome: 'dead',
          status: 404,
          reason: 'HTTP 404',
          chars: 0,
        },
      ],
      { texts: 2, changes: 0, dead: 1, unreadable: 0, errors: 0 },
      true,
    );
    expect(s).toContain('1 liens morts');
    expect(s).toContain('pavillons sans aucun texte lu : PT');
    expect(s).toContain('B \\| x');
  });
});

describe('liste des textes', () => {
  it('lue sur bordee.app ; refusée si vide ou en erreur', async () => {
    const ok = async (): Promise<Response> =>
      Response.json({ texts: [text()] });
    expect(
      (
        await loadRegistry(
          'https://bordee.app/veille/textes-surveilles.json',
          ok,
        )
      ).texts,
    ).toHaveLength(1);
    await expect(
      loadRegistry('https://x/l.json', async () =>
        Response.json({ texts: [] }),
      ),
    ).rejects.toThrow(/vide/);
    await expect(
      loadRegistry(
        'https://x/l.json',
        async () => new Response('', { status: 404 }),
      ),
    ).rejects.toThrow(/404/);
  });
});
