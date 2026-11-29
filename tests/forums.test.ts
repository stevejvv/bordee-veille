import { describe, expect, it } from 'vitest';

import { createSite, type FetchLike, type Site } from '../src/check.ts';
import {
  ingestUrl,
  readForum,
  renderSummary,
  selectForums,
} from '../src/forums-main.ts';
import { extractTopics } from '../src/forums/listing.ts';
import { FORUMS, type ForumSource } from '../src/forums/sources.ts';
import { fold, themesOf, THEMES } from '../src/forums/triage.ts';

const forum = (key: string): ForumSource => {
  const f = FORUMS.find((x) => x.key === key);
  if (!f) throw new Error(key);
  return f;
};

const page = (body: string): string =>
  `<!doctype html><html><body><main>${body}${'<p>Forum de plaisance, sujets récents.</p>'.repeat(120)}</main></body></html>`;

function fakeFetch(routes: Record<string, () => Response>): FetchLike {
  return (url) => {
    const u = new URL(url);
    const hit = routes[u.origin + u.pathname] ?? routes[u.pathname];
    return Promise.resolve(hit ? hit() : new Response('', { status: 404 }));
  };
}
const html = (body: string) => () =>
  new Response(page(body), {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
const sitesNoDelay = (...origins: string[]): Map<string, Site> =>
  new Map(origins.map((o) => [o, { ...createSite(o), delayMs: 0 }]));

describe('forums : la liste des pilotes', () => {
  it('cinq forums, clés uniques, pages en https du même forum', () => {
    expect(FORUMS).toHaveLength(5);
    expect(new Set(FORUMS.map((f) => f.key)).size).toBe(5);
    for (const f of FORUMS) {
      expect(f.key).toMatch(/^[a-z0-9-]{2,40}$/);
      expect(f.url.startsWith('https://')).toBe(true);
      expect(f.listings.length).toBeGreaterThan(0);
      for (const l of f.listings) expect(l.startsWith('https://')).toBe(true);
    }
  });
  it('--only choisit par clé', () => {
    expect(selectForums('pneuboat, segeln-forum').map((f) => f.key)).toEqual([
      'pneuboat',
      'segeln-forum',
    ]);
    expect(selectForums(undefined)).toHaveLength(5);
    expect(selectForums('inconnu')).toEqual([]);
  });
});

describe('forums : sujets d’une page de liste', () => {
  it('Hisse et Oh : sujets des deux domaines, sans annonces ni doublon', () => {
    const topics = extractTopics(
      `<a href="/av/sailboats">Annonces de voiliers</a>
       <a class="text-d-title" href="/sailing/le-journal-de-bord-electronique-officiellement-autorise">Le journal de bord électronique officiellement autorisé</a>
       <a href="/sailing/le-journal-de-bord-electronique-officiellement-autorise">Le journal de bord…</a>
       <a href="/users/toto">toto</a>
       <a href="https://ailleurs.example/sailing/faux-sujet">Un sujet d’un autre site</a>
       <a href="/tavern/declaration-obligatoire-sortie">Déclaration obligatoire sortie   et retour ?</a>`,
      'https://apps.hisse-et-oh.com/tags/reglementation',
      forum('hisse-et-oh'),
    );
    expect(topics).toEqual([
      {
        url: 'https://www.hisse-et-oh.com/sailing/le-journal-de-bord-electronique-officiellement-autorise',
        title: 'Le journal de bord électronique officiellement autorisé',
      },
      {
        url: 'https://www.hisse-et-oh.com/tavern/declaration-obligatoire-sortie',
        title: 'Déclaration obligatoire sortie et retour ?',
      },
    ]);
  });
  it('Sail The World : jamais le pseudo de l’auteur, ni les annonces, ni un titre coupé', () => {
    const topics = extractTopics(
      `<a href="/fr/forums/securite-en-haute-mer/mal-de-mer">Mal de mer?</a>
       <a href="/fr/forums/securite-en-haute-mer/mal-de-mer">par Kabir</a>
       <a href="/fr/forums/cafe-du-port/inquietude-dun-navire">Inquietude d'un...</a>
       <a href="/fr/forums/puces-nautiques/bouteilles-gaz-propane">bouteilles gaz propane</a>
       <a href="/fr/forums/securite-en-haute-mer">Securite en haute mer</a>`,
      'https://stw.fr/forum',
      forum('sail-the-world'),
    );
    expect(topics).toEqual([
      {
        url: 'https://stw.fr/fr/forums/securite-en-haute-mer/mal-de-mer',
        title: 'Mal de mer?',
      },
    ]);
  });
  it('Pneuboat : « Re: » retiré, « Dernier message » ignoré, ancre du message retirée', () => {
    const base = '/13-armement-securite-administratif-legislation';
    const topics = extractTopics(
      `<a href="${base}/4544-vhf-sur-le-lac-leman">Re: VHF sur le lac Léman?</a>
       <a href="${base}/4544-vhf-sur-le-lac-leman#701432">Dernier message</a>
       <a href="${base}">Armement/sécurité</a>`,
      'https://my.pneuboat.com/forum/13-armement-securite-administratif-legislation',
      forum('pneuboat'),
    );
    expect(topics).toEqual([
      {
        url: `https://my.pneuboat.com${base}/4544-vhf-sur-le-lac-leman`,
        title: 'VHF sur le lac Léman?',
      },
    ]);
  });
  it('Segeln-Forum et Amici della Vela : paramètres retirés de l’adresse', () => {
    expect(
      extractTopics(
        `<a href="https://www.segeln-forum.de/thread/98527-versicherung-einhandsegeln/?action=firstNew">Versicherung Einhandsegeln</a>
         <a href="https://www.segeln-forum.de/board/43-regeln-gesetze/">Regeln &amp; Gesetze</a>`,
        'https://www.segeln-forum.de/board/43-regeln-gesetze/',
        forum('segeln-forum'),
      ),
    ).toEqual([
      {
        url: 'https://www.segeln-forum.de/thread/98527-versicherung-einhandsegeln/',
        title: 'Versicherung Einhandsegeln',
      },
    ]);
    expect(
      extractTopics(
        `<a href="Thread-zattera-scaduta-a-bordo">Zattera scaduta a bordo</a>
         <a href="Thread-zattera-scaduta-a-bordo?action=lastpost">Ultimo messaggio</a>`,
        'https://forum.amicidellavela.it/Forum-sicurezza-a-bordo',
        forum('amici-della-vela'),
      ),
    ).toEqual([
      {
        url: 'https://forum.amicidellavela.it/Thread-zattera-scaduta-a-bordo',
        title: 'Zattera scaduta a bordo',
      },
    ]);
  });
});

describe('forums : le tri par mots', () => {
  it('fold : sans accents ni ponctuation', () => {
    expect(fold('Mann über Bord – Maßnahmen !')).toBe(
      'mann uber bord massnahmen',
    );
    expect(fold('Carnet d’entretien')).toBe("carnet d'entretien");
  });
  it('garde ce qui touche à Bordée, avec ses thèmes', () => {
    expect(
      themesOf('Le journal de bord électronique officiellement autorisé', 'fr'),
    ).toEqual(['journal']);
    expect(themesOf('pavillon français navigant en italie', 'fr')).toEqual([
      'pavillon',
    ]);
    expect(themesOf('Gilet obligatoire au mouillage ?', 'fr')).toEqual([
      'armement',
      'gestes',
    ]);
    expect(themesOf('Logbuch-Pflicht unter deutscher Flagge', 'de')).toEqual([
      'journal',
      'pavillon',
    ]);
    expect(themesOf('Mann über Bord Manöver', 'de')).toEqual(['securite']);
    expect(themesOf('Zattera, grab bag, obblighi e buonsenso', 'it')).toEqual([
      'armement',
    ]);
    expect(
      themesOf('Electronic logbook accepted by the flag state?', 'en'),
    ).toEqual(['journal', 'pavillon']);
  });
  it('écarte le reste, et ne coupe pas un mot en deux', () => {
    expect(themesOf('Route du Rhum 2026 : suivre la course', 'fr')).toEqual([]);
    expect(themesOf('Paris, capitale du nautisme', 'fr')).toEqual([]);
    expect(themesOf('Un trois-quarts de travers', 'fr')).toEqual(['quarts']);
    expect(themesOf('Dieselmotor entkalken', 'de')).toEqual([]);
    expect(themesOf('Ankerwinde defekt', 'de')).toEqual([]);
  });
  it('thèmes : la liste de la migration 049', () => {
    expect([...THEMES]).toEqual([
      'journal',
      'pavillon',
      'armement',
      'quarts',
      'gestes',
      'securite',
      'suivi',
      'maree_meteo',
      'entretien',
    ]);
  });
});

describe('forums : lecture d’un forum', () => {
  const pneu = forum('pneuboat');
  const base = 'https://my.pneuboat.com';
  const list = '/forum/13-armement-securite-administratif-legislation';
  it('lu : sujets vus, questions gardées', async () => {
    const r = await readForum(
      pneu,
      sitesNoDelay(base),
      fakeFetch({
        [list]: html(
          `<a href="/13-armement-securite-administratif-legislation/1-extincteur">Extincteur</a>
           <a href="/13-armement-securite-administratif-legislation/2-couleur-de-la-coque">Couleur de la coque</a>`,
        ),
      }),
    );
    expect(r.outcome).toBe('read');
    expect(r.seen).toBe(2);
    expect(r.questions).toEqual([
      {
        url: `${base}/13-armement-securite-administratif-legislation/1-extincteur`,
        title: 'Extincteur',
        themes: ['armement'],
      },
    ]);
    expect(r.flags).toEqual(['FR']);
  });
  it('refus du site : non lu, sans rien contourner', async () => {
    const r = await readForum(
      pneu,
      sitesNoDelay(base),
      fakeFetch({ [list]: () => new Response('', { status: 403 }) }),
    );
    expect(r.outcome).toBe('unreadable');
    expect(r.http_status).toBe(403);
    expect(r.questions).toEqual([]);
  });
  it('robots.txt interdit la page : non lu', async () => {
    const r = await readForum(
      pneu,
      sitesNoDelay(base),
      fakeFetch({
        '/robots.txt': () =>
          new Response('User-agent: *\nDisallow: /forum/', {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          }),
        [list]: html(
          '<a href="/13-armement-securite-administratif-legislation/1-extincteur">Extincteur</a>',
        ),
      }),
    );
    expect(r.outcome).toBe('unreadable');
    expect(r.reason).toContain('robots.txt');
  });
  it('page lue sans aucun sujet : la forme a changé, signalé', async () => {
    const r = await readForum(
      pneu,
      sitesNoDelay(base),
      fakeFetch({ [list]: html('<a href="/autre">Autre chose ici</a>') }),
    );
    expect(r.outcome).toBe('unreadable');
    expect(r.reason).toContain('aucun sujet');
  });
  it('une page sur deux en panne : partiel', async () => {
    const heo = forum('hisse-et-oh');
    const r = await readForum(
      heo,
      sitesNoDelay(
        'https://www.hisse-et-oh.com',
        'https://apps.hisse-et-oh.com',
      ),
      fakeFetch({
        'https://www.hisse-et-oh.com/': html(
          '<a href="/sailing/acte-de-francisation">Acte de francisation</a>',
        ),
        'https://apps.hisse-et-oh.com/tags/reglementation': () =>
          new Response('', { status: 503 }),
      }),
    );
    expect(r.outcome).toBe('partial');
    expect(r.questions).toHaveLength(1);
    expect(r.reason).toContain('503');
  });
});

describe('forums : envoi et résumé', () => {
  it('adresse de forums_ingest déduite de veille_ingest', () => {
    expect(ingestUrl('https://x.supabase.co/functions/v1/veille_ingest')).toBe(
      'https://x.supabase.co/functions/v1/forums_ingest',
    );
  });
  it('résumé lisible', async () => {
    const s = renderSummary(
      [
        {
          key: 'pneuboat',
          name: 'Pneuboat',
          url: 'https://my.pneuboat.com/',
          lang: 'fr',
          flags: ['FR'],
          outcome: 'read',
          http_status: 200,
          reason: null,
          seen: 30,
          questions: [
            {
              url: 'https://my.pneuboat.com/a',
              title: 'Extincteur [2026] | avis',
              themes: ['armement'],
            },
          ],
        },
      ],
      'Essai : rien envoyé.',
    );
    expect(s).toContain('| Pneuboat | read | 30 | 1 |');
    expect(s).toContain('- [armement] Extincteur  2026    avis');
  });
});
