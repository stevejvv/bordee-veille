import { describe, expect, it } from 'vitest';

import type { FetchLike } from '../src/check.ts';
import { latestXmlUrl, nzFetch, nzWorkId } from '../src/nz.ts';
import { officialRoute } from '../src/official.ts';

const KEY = 'cle-de-test';
const LIST = {
  results: [
    {
      version_id: 'act_public_1994_104_en_2026-11-01',
      formats: [
        { type: 'pdf', url: 'https://www.legislation.govt.nz/act/public/1994/104/en/2026-11-01.pdf' },
        { type: 'xml', url: 'https://www.legislation.govt.nz/act/public/1994/104/en/2026-11-01.xml' },
      ],
    },
    {
      version_id: 'act_public_1994_104_en_2025-01-01',
      formats: [{ type: 'xml', url: 'https://www.legislation.govt.nz/old.xml' }],
    },
  ],
  total: 2,
  page: 1,
};

function server(opts: { listStatus?: number } = {}) {
  const calls: { url: string; key: string | undefined }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const key = (init.headers as Record<string, string> | undefined)?.['X-Api-Key'];
    calls.push({ url, key });
    if (url.startsWith('https://api.legislation.govt.nz/v0/works/')) {
      if (opts.listStatus) return new Response('non', { status: opts.listStatus });
      return Response.json(LIST);
    }
    if (url.endsWith('2026-11-01.xml'))
      return new Response('<act><title>Maritime Transport Act 1994</title><p>Texte</p></act>', {
        headers: { 'content-type': 'application/xml' },
      });
    return new Response('?', { status: 404 });
  };
  return { fetchImpl, calls };
}

describe('Nouvelle-Zélande', () => {
  it('déduit l’identifiant d’œuvre des adresses du registre', () => {
    expect(nzWorkId('/act/public/1994/104/en/latest/')).toBe('act_public_1994_104');
    expect(nzWorkId('/secondary-legislation/pco-drafted/1998/444/en/latest')).toBe(
      'secondary-legislation_pco-drafted_1998_444',
    );
    expect(nzWorkId('/bill/members/2025/143/en/latest/')).toBe('bill_members_2025_143');
    expect(nzWorkId('/learn-more/')).toBeNull();
  });

  it('route les pages legislation.govt.nz vers l’API', () => {
    const r = officialRoute({ url: 'https://www.legislation.govt.nz/act/public/2026/57/en/latest/' });
    expect(r?.url).toBe(
      'https://api.legislation.govt.nz/v0/works/act_public_2026_57/versions/?sort=desc#nz=latest-xml',
    );
    expect(r?.decoder).toBeDefined();
  });

  it('prend le XML de la version la plus récente', () => {
    expect(latestXmlUrl(LIST)).toBe(
      'https://www.legislation.govt.nz/act/public/1994/104/en/2026-11-01.xml',
    );
    expect(latestXmlUrl({ results: [] })).toBeNull();
    expect(latestXmlUrl(null)).toBeNull();
  });

  it('lit la dernière version avec la clé dans l’en-tête, jamais dans l’adresse', async () => {
    const { fetchImpl, calls } = server();
    const res = await nzFetch(fetchImpl, KEY)(
      'https://api.legislation.govt.nz/v0/works/act_public_1994_104/versions/?sort=desc#nz=latest-xml',
      {},
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Maritime Transport Act 1994');
    expect(calls.map((c) => c.key)).toEqual([KEY, KEY]);
    expect(calls.every((c) => !c.url.includes(KEY) && !c.url.includes('#'))).toBe(true);
  });

  it('sans clé : illisible (401), sans rien demander', async () => {
    const { fetchImpl, calls } = server();
    const res = await nzFetch(fetchImpl, undefined)(
      'https://api.legislation.govt.nz/v0/works/act_public_1994_104/versions/?sort=desc#nz=latest-xml',
      {},
    );
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('refus de l’API : son code est rendu tel quel', async () => {
    const { fetchImpl } = server({ listStatus: 403 });
    const res = await nzFetch(fetchImpl, KEY)(
      'https://api.legislation.govt.nz/v0/works/act_public_1994_104/versions/?sort=desc#nz=latest-xml',
      {},
    );
    expect(res.status).toBe(403);
  });

  it('ne donne pas la clé aux autres sites', async () => {
    const { fetchImpl, calls } = server();
    await nzFetch(fetchImpl, KEY)('https://example.org/', {});
    expect(calls[0]?.key).toBeUndefined();
  });
});
