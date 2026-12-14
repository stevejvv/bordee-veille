import { describe, expect, it } from 'vitest';

import {
  checkText,
  createSite,
  type FetchLike,
  type RegistryText,
  sha256,
} from '../src/check.ts';
import { normalize } from '../src/extract.ts';
import { bySite, memoFetch, readText } from '../src/main.ts';
import {
  ecfrDecoder,
  egovText,
  finlexDecoder,
  officialRoute,
  xmlDecoder,
  xmlText,
} from '../src/official.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const text = (over: Partial<RegistryText> = {}): RegistryText => ({
  id: 'dk-765',
  flag: 'DK',
  title: 'BEK nr. 765',
  url: 'https://www.retsinformation.dk/eli/lta/2024/765',
  alternates: [],
  ...over,
});
const PARA = Array.from(
  { length: 30 },
  (_, i) =>
    `<Stk><Char>Stk. ${i}. Fartøjet skal medføre redningsveste.</Char></Stk>`,
).join('');
const DK_XML = `<?xml version="1.0" encoding="utf-8"?><Dokument><Meta><DocumentTitle>BEK</DocumentTitle><DateOfPublication>2026-12-10</DateOfPublication></Meta><DokumentIndhold>${PARA}</DokumentIndhold></Dokument>`;

/** Faux serveur, par adresse complète ; robots.txt absent partout. */
function fakeFetch(routes: Record<string, () => Response>): {
  fetch: FetchLike;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    fetch: async (url) => {
      calls.push(url);
      const route = routes[url];
      return route ? route() : new Response('absent', { status: 404 });
    },
  };
}
const quick = (origin: string) => ({ ...createSite(origin), delayMs: 0 });
const xml = (body: string): Response =>
  new Response(body, { headers: { 'content-type': 'application/xml' } });
const htmlPage = (body: string): Response =>
  new Response(`<html><body>${body}</body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

describe('accès officiels : adresses', () => {
  it('chaque site connu a sa règle, les autres gardent leur page', () => {
    expect(
      officialRoute({
        url: 'https://www.ecfr.gov/current/title-33/chapter-I/subchapter-S/part-175',
      })?.url,
    ).toBe('https://www.govinfo.gov/bulkdata/ECFR/title-33/ECFR-title33.xml');
    expect(officialRoute(text())?.url).toBe(
      'https://www.retsinformation.dk/eli/lta/2024/765/xml',
    );
    expect(
      officialRoute({ url: 'https://www.finlex.fi/fi/lainsaadanto/2019/782' })
        ?.url,
    ).toBe(
      'https://opendata.finlex.fi/finlex/avoindata/v1/akn/fi/act/statute-consolidated/2019/782',
    );
    expect(
      officialRoute({ url: 'https://laws.e-gov.go.jp/law/308AC0000000011' })
        ?.url,
    ).toBe('https://laws.e-gov.go.jp/api/2/law_data/308AC0000000011');
    expect(
      officialRoute({ url: 'https://www.legislation.gov.uk/uksi/2020/673' }),
    ).toBeNull();
    expect(
      officialRoute({
        url: 'https://www.finlex.fi/fi/viranomaiset/maarayskokoelmat/traficom-meriliikenne/2020/46149',
      }),
    ).toBeNull();
  });

  it('un texte lu par un accès officiel compte pour le site de cet accès', () => {
    const sites = bySite([
      text(),
      text({ id: 'jp', url: 'https://laws.e-gov.go.jp/law/308AC0000000011' }),
      text({ id: 'gb', url: 'https://www.legislation.gov.uk/uksi/2020/673' }),
    ]);
    expect([...sites.keys()].sort()).toEqual([
      'https://laws.e-gov.go.jp',
      'https://www.legislation.gov.uk',
      'https://www.retsinformation.dk',
    ]);
  });
});

describe('accès officiels : lecture', () => {
  it('XML : métadonnées retirées, une ligne par bloc, renvois dans la ligne', () => {
    const out = xmlText(
      '<act><meta><FRBRdate date="2026-10-15" name="dateProduced"/></meta><section><num>1 §</num><content><p>Katso <ref href="x">laki 674/1994</ref> &amp; muut.</p></content></section></act>',
    );
    expect(out).toBe('1 §\nKatso laki 674/1994 & muut.');
    expect(xmlText(DK_XML)).not.toContain('2026-12-10');
    expect(
      xmlDecoder(enc('<!doctype html><html></html>'), 'text/html'),
    ).toBeNull();
  });

  it('Finlex : la version consolidée la plus récente', () => {
    const doc = (v: string, body: string): string =>
      `<akomaNtoso><act><meta><FRBRthis value="/akn/fi/act/statute-consolidated/1994/674/fin@${v}/!main"/></meta><body><p>${body}</p></body></act></akomaNtoso>`;
    const list = `<AknXmlList><Results>${doc('20150077', 'vanha')}${doc('20160860', 'uusi')}${doc('20150872', 'keski')}</Results></AknXmlList>`;
    expect(finlexDecoder(enc(list), 'application/xml')).toBe('uusi');
  });

  it('e-Gov : texte sans les lectures des kanji', () => {
    expect(
      egovText({
        tag: 'Law',
        children: [
          { tag: 'LawTitle', children: ['小型船舶安全規則'] },
          {
            tag: 'Sentence',
            children: [
              '救命',
              {
                tag: 'Ruby',
                children: ['胴衣', { tag: 'Rt', children: ['どうい'] }],
              },
              'を備える。',
            ],
          },
        ],
      }),
    ).toBe('小型船舶安全規則\n救命胴衣を備える。');
  });

  it('CFR : la partie demandée, même si le chapitre couvre deux volumes', () => {
    const part = (n: string, body: string): string =>
      `<DIV5 N="${n}" TYPE="PART"><HEAD>PART ${n}</HEAD><P>${body}</P></DIV5>`;
    const title = `<?xml version="1.0"?><DLPSTEXTCLASS><DIV1 N="1" TYPE="TITLE"><DIV3 N="I" TYPE="CHAPTER"><DIV4 N="A" TYPE="SUBCHAP">${part('1', 'un')}</DIV4></DIV3></DIV1><DIV1 N="2" TYPE="TITLE"><DIV3 N="I" TYPE="CHAPTER"><DIV4 N="S" TYPE="SUBCHAP">${part('175', 'Each boat must carry a wearable PFD.')}</DIV4></DIV3></DIV1></DLPSTEXTCLASS>`;
    const read = ecfrDecoder({ chapter: 'I', subchapter: 'S', part: '175' });
    expect(read(enc(title), 'text/xml')).toBe(
      'PART 175\nEach boat must carry a wearable PFD.',
    );
    expect(ecfrDecoder({ part: '999' })(enc(title), 'text/xml')).toBeNull();
  });

  it('page entière dans un formulaire (site ASP.NET) : lue quand même', async () => {
    const long = Array.from(
      { length: 20 },
      (_, i) => `<p>§ ${i} Jeder Jacht ist ein Rettungsmittel mitzuführen.</p>`,
    ).join('');
    const f = fakeFetch({
      'https://www.ris.bka.gv.at/loi': () =>
        htmlPage(
          `<form id="aspnetForm"><div id="content">${long}</div></form>`,
        ),
    });
    const o = await checkText(
      quick('https://www.ris.bka.gv.at'),
      text({ url: 'https://www.ris.bka.gv.at/loi' }),
      f.fetch,
    );
    expect(o.kind).toBe('read');
  });
});

describe('accès officiels : sans fausse alerte', () => {
  const api = 'https://www.retsinformation.dk/eli/lta/2024/765/xml';
  const page = 'https://www.retsinformation.dk/eli/lta/2024/765';
  const apiHash = sha256(normalize(xmlText(DK_XML)));
  const pageSites = new Map<string, ReturnType<typeof quick>>();
  const pageSite = (origin: string) => {
    const s = pageSites.get(origin) ?? quick(origin);
    pageSites.set(origin, s);
    return s;
  };
  const PAGE = `<main>${Array.from({ length: 20 }, (_, i) => `<p>Stk. ${i}. Redningsveste om bord.</p>`).join('')}</main>`;
  const pageHash = async (): Promise<string> => {
    const o = await checkText(
      quick('https://x.dk'),
      text({ url: 'https://x.dk/p' }),
      fakeFetch({ 'https://x.dk/p': () => htmlPage(PAGE) }).fetch,
    );
    return o.kind === 'read' ? o.hash : '';
  };

  it('texte jamais lu : l’accès officiel devient la référence, sans lire la page', async () => {
    const f = fakeFetch({ [api]: () => xml(DK_XML) });
    const r = await readText(
      text(),
      quick('https://www.retsinformation.dk'),
      null,
      pageSite,
      f.fetch,
    );
    expect(r.via).toBe('XML Retsinformation (Danemark)');
    expect(r.outcome).toMatchObject({ kind: 'read', hash: apiHash });
    expect(f.calls).not.toContain(page);
  });

  it('référence prise sur la page : la page est gardée tant qu’elle la donne', async () => {
    const ref = await pageHash();
    const f = fakeFetch({
      [api]: () => xml(DK_XML),
      [page]: () => htmlPage(PAGE),
    });
    const r = await readText(
      text(),
      quick('https://www.retsinformation.dk'),
      ref,
      pageSite,
      f.fetch,
    );
    expect(r.via).toBeNull();
    expect(r.outcome).toMatchObject({ kind: 'read', hash: ref });
  });

  it('accès officiel en panne, référence déjà prise : pas de page différente envoyée', async () => {
    const f = fakeFetch({
      [api]: () => new Response('panne', { status: 403 }),
      [page]: () => htmlPage(PAGE),
    });
    const r = await readText(
      text(),
      quick('https://www.retsinformation.dk'),
      apiHash,
      pageSite,
      f.fetch,
    );
    expect(r.outcome.kind).toBe('unreadable');
    expect(r.via).toBe('XML Retsinformation (Danemark)');
  });

  it('accès officiel en panne, texte jamais lu : la page sert de repli', async () => {
    const f = fakeFetch({
      [api]: () => new Response('panne', { status: 403 }),
      [page]: () => htmlPage(PAGE),
    });
    const r = await readText(
      text(),
      quick('https://www.retsinformation.dk'),
      null,
      pageSite,
      f.fetch,
    );
    expect(r.outcome.kind).toBe('read');
    expect(r.via).toBeNull();
  });

  it('gros fichier partagé : un seul téléchargement pour plusieurs textes', async () => {
    const f = fakeFetch({
      'https://www.govinfo.gov/bulkdata/t.xml': () => xml(DK_XML),
    });
    const shared = memoFetch(f.fetch, (u) => u.includes('/bulkdata/'));
    const a = await (
      await shared('https://www.govinfo.gov/bulkdata/t.xml', {})
    ).text();
    const b = await (
      await shared('https://www.govinfo.gov/bulkdata/t.xml', {})
    ).text();
    expect(a).toBe(b);
    expect(f.calls).toHaveLength(1);
  });
});

describe('Canada et fichiers sans texte (14/12/2026)', () => {
  it('Justice Canada : XML officiel sur GitHub', () => {
    expect(
      officialRoute({
        url: 'https://laws-lois.justice.gc.ca/fra/reglements/DORS-2010-91/TexteComplet.html',
      })?.url,
    ).toBe(
      'https://raw.githubusercontent.com/justicecanada/laws-lois-xml/main/fra/reglements/DORS-2010-91.xml',
    );
    expect(
      officialRoute({ url: 'https://laws-lois.justice.gc.ca/fra/lois/C-10.15/TexteComplet.html' })?.url,
    ).toBe('https://raw.githubusercontent.com/justicecanada/laws-lois-xml/main/fra/lois/C-10.15.xml');
    expect(officialRoute({ url: 'https://tc.canada.ca/sites/default/files/x.pdf' })).toBeNull();
  });

  it('un document Word est surveillé par son empreinte, stable', async () => {
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]);
    const fetchImpl: FetchLike = async (url) =>
      url.endsWith('/robots.txt')
        ? new Response('', { status: 404 })
        : new Response(bytes.slice(), { status: 200, headers: { 'content-type': 'application/msword' } });
    const t: RegistryText = { id: 'ua-doc', flag: 'UA', title: 'doc', url: 'https://x.gov.ua/a.doc', alternates: [] };
    const a = await checkText(quick('https://x.gov.ua'), t, fetchImpl);
    const b = await checkText(quick('https://x.gov.ua'), t, fetchImpl);
    expect(a.kind).toBe('read');
    expect(a).toEqual(b);
    if (a.kind === 'read') expect(a.text).toContain('Taille : 7 octets');
  });
});
