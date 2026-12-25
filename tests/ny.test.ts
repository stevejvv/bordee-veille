import { describe, expect, it } from 'vitest';

import type { FetchLike } from '../src/check.ts';
import { nyFetch, nyLawRef, nyLawText, nyLawUrl } from '../src/ny.ts';
import { officialRoute } from '../src/official.ts';

const KEY = 'cle-de-test';
const DOC = {
  success: true,
  responseType: 'law-doc-info-detail',
  result: { lawId: 'NAV', locationId: '45', title: 'Reckless operation of a vessel; speed', text: '§ 45. Texte\\n  de la loi' },
};

describe('New York, service Open Legislation', () => {
  it('reconnaît la page d’un article du Sénat', () => {
    expect(nyLawRef('/legislation/laws/NAV/79-A')).toEqual({ law: 'NAV', location: '79-A' });
    expect(nyLawRef('/legislation/laws/NAV')).toBeNull();
    expect(nyLawRef('/legislation/bills/2025/S1')).toBeNull();
  });

  it('la route officielle ne contient jamais la clé', () => {
    const r = officialRoute({ url: 'https://www.nysenate.gov/legislation/laws/NAV/79-A' });
    expect(r?.url).toBe('https://legislation.nysenate.gov/api/3/laws/NAV/79-A#ny=law-text');
    expect(nyLawUrl('NAV', '45')).not.toContain('key');
  });

  it('ajoute la clé au dernier moment et rend le texte de l’article', async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      return Response.json(DOC);
    };
    const res = await nyFetch(fetchImpl, KEY)(nyLawUrl('NAV', '45'), {});
    expect(calls).toEqual([`https://legislation.nysenate.gov/api/3/laws/NAV/45?key=${KEY}`]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('Reckless operation of a vessel; speed\n§ 45. Texte\n  de la loi');
  });

  it('sans clé : illisible, sans appel', async () => {
    let called = false;
    const fetchImpl: FetchLike = async () => {
      called = true;
      return Response.json(DOC);
    };
    const res = await nyFetch(fetchImpl, undefined)(nyLawUrl('NAV', '45'), {});
    expect(res.status).toBe(401);
    expect(called).toBe(false);
  });

  it('une panne ne laisse pas fuir la clé', async () => {
    const fetchImpl: FetchLike = async (url) => {
      throw new Error(`fetch failed: ${url}`);
    };
    const res = await nyFetch(fetchImpl, KEY)(nyLawUrl('NAV', '45'), {});
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(KEY);
  });

  it('refus du service ou réponse sans texte : illisible', async () => {
    const refus: FetchLike = async () => new Response('non', { status: 401 });
    expect((await nyFetch(refus, KEY)(nyLawUrl('NAV', '45'), {})).status).toBe(401);
    expect(nyLawText({ success: false })).toBeNull();
    expect(nyLawText({ success: true, result: { text: ' ' } })).toBeNull();
  });

  it('les autres adresses passent sans clé', async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      return new Response('ok');
    };
    await nyFetch(fetchImpl, KEY)('https://www.nysenate.gov/', {});
    expect(calls).toEqual(['https://www.nysenate.gov/']);
  });
});
