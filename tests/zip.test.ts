import { describe, expect, it } from 'vitest';

import type { FetchLike } from '../src/check.ts';
import { icelandDecoder, officialRoute } from '../src/official.ts';
import { parseZipMemberUrl, zipFetch, zipMemberUrl } from '../src/zip.ts';

// Petit zip fait avec Python : deux XML compressés (noms à la Hong Kong,
// avec une barre oblique inverse) et un fichier stocké sans compression.
const ZIP = Uint8Array.from(
  atob(
    'UEsDBBQAAAAIAASljl2GOfYDeAAAAIkAAAAsAAAAY2FwXzU0OF9lbl9jXGNhcF81NDhfMjAyNTA4MjQwMDAwMDBfZW5fYy54bWwVjUEKwjAQRa/y6UpBWruP6QWULgT3IRlNIMmEzCA9vnHzeYvH+2Y7SsaXuiSut2mdr9NmTWBvTbMP6j66qnjG1FqqH5zu7F3Gi0Qoyxl7D6m66ukCIa+jgXVg5K7QpJngaoDnUmhIYxT8hsYkUDp0NkuzZvnf/QBQSwMEFAAAAAgABKWOXSV6PXBIAAAATQAAAC4AAABjYXBfNTQ4RF9lbl9jXGNhcF81NDhEXzIwMjMwNTA1MDAwMDAwX2VuX2MueG1ss7GvyM1RKEstKs7Mz7NVMtQzULK3s0nJT7azKbBzTi0qyUzLTE4sAUoqJOalKPhkJqfmFWfmpSsEpaaX5oAlbPQL7Gz0QVoAUEsDBBQAAAAAAASljl3I8LalBwAAAAcAAAAKAAAAc3RvcmVkLnR4dGJvbmpvdXJQSwECFAMUAAAACAAEpY5dhjn2A3gAAACJAAAALAAAAAAAAAAAAAAAgAEAAAAAY2FwXzU0OF9lbl9jXGNhcF81NDhfMjAyNTA4MjQwMDAwMDBfZW5fYy54bWxQSwECFAMUAAAACAAEpY5dJXo9cEgAAABNAAAALgAAAAAAAAAAAAAAgAHCAAAAY2FwXzU0OERfZW5fY1xjYXBfNTQ4RF8yMDIzMDUwNTAwMDAwMF9lbl9jLnhtbFBLAQIUAxQAAAAAAASljl3I8LalBwAAAAcAAAAKAAAAAAAAAAAAAACAAVYBAABzdG9yZWQudHh0UEsFBgAAAAADAAMA7gAAAIUBAAAAAA==',
  ),
  (c) => c.charCodeAt(0),
);
const URL_ZIP = 'https://resource.data.one.gov.hk/doj/data/test.zip';

/** Serveur qui accepte « Range » (bytes=-N ou bytes=a-b) sur ZIP. */
function server(opts: { status?: number; noRange?: boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const r = (init.headers as Record<string, string>).Range ?? '';
    calls.push(`${url} ${r}`);
    if (opts.status) return new Response('non', { status: opts.status });
    if (opts.noRange) return new Response(ZIP.slice(), { status: 200 });
    let a: number;
    let b: number;
    const suffix = /^bytes=-(\d+)$/.exec(r);
    const span = /^bytes=(\d+)-(\d+)$/.exec(r);
    if (suffix) {
      a = Math.max(0, ZIP.length - Number(suffix[1]));
      b = ZIP.length - 1;
    } else if (span) {
      a = Number(span[1]);
      b = Math.min(ZIP.length - 1, Number(span[2]));
    } else return new Response(ZIP.slice(), { status: 200 });
    return new Response(ZIP.slice(a, b + 1), {
      status: 206,
      headers: { 'content-range': `bytes ${a}-${b}/${ZIP.length}` },
    });
  };
  return { fetchImpl, calls };
}

describe('lecture d’un fichier dans un zip distant', () => {
  it('lit un XML compressé sans télécharger tout le zip', async () => {
    const { fetchImpl, calls } = server();
    const url = zipMemberUrl(URL_ZIP, /^cap_548D_en_c[\\/]cap_548D_\d+_en_c\.xml$/, 'application/xml');
    const res = await zipFetch(fetchImpl)(url, { headers: {} });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/xml');
    expect(await res.text()).toContain('Certification and Licensing Regulation');
    expect(calls.every((c) => c.includes('bytes='))).toBe(true);
  });

  it('lit un fichier stocké sans compression', async () => {
    const { fetchImpl } = server();
    const res = await zipFetch(fetchImpl)(zipMemberUrl(URL_ZIP, /^stored\.txt$/, 'text/plain'), { headers: {} });
    expect(await res.text()).toBe('bonjour');
  });

  it('garde la table des matières pour le texte suivant du même zip', async () => {
    const { fetchImpl, calls } = server();
    const f = zipFetch(fetchImpl);
    await f(zipMemberUrl(URL_ZIP, /^stored\.txt$/, 'text/plain'), { headers: {} });
    await f(zipMemberUrl(URL_ZIP, /cap_548_\d+/, 'application/xml'), { headers: {} });
    expect(calls.filter((c) => c.endsWith('bytes=-1048576'))).toHaveLength(1);
  });

  it('rend 404 pour un fichier absent, et le refus du serveur tel quel', async () => {
    const absent = await zipFetch(server().fetchImpl)(zipMemberUrl(URL_ZIP, /^rien$/, 'text/plain'), { headers: {} });
    expect(absent.status).toBe(404);
    const refus = await zipFetch(server({ status: 403 }).fetchImpl)(zipMemberUrl(URL_ZIP, /x/, 'text/plain'), { headers: {} });
    expect(refus.status).toBe(403);
    const sansRange = await zipFetch(server({ noRange: true }).fetchImpl)(zipMemberUrl(URL_ZIP, /x/, 'text/plain'), { headers: {} });
    expect(sansRange.status).toBe(406);
  });

  it('laisse passer une adresse ordinaire', async () => {
    const { fetchImpl, calls } = server();
    await zipFetch(fetchImpl)('https://example.org/page', { headers: {} });
    expect(calls).toEqual(['https://example.org/page ']);
    expect(parseZipMemberUrl('https://example.org/page#section')).toBeNull();
  });
});

describe('routes des données ouvertes en zip', () => {
  it('Hong Kong : chapitre et tranche de zip', () => {
    const r = officialRoute({ url: 'https://www.elegislation.gov.hk/hk/cap548D!en' });
    const z = parseZipMemberUrl(r!.url)!;
    expect(z.zipUrl).toBe('https://resource.data.one.gov.hk/doj/data/hkel_c_leg_cap_301_cap_600_en.zip');
    expect(z.member.test('cap_548D_en_c\\cap_548D_20230505000000_en_c.xml')).toBe(true);
    expect(z.member.test('cap_548DA_en_c\\cap_548DA_20230505000000_en_c.xml')).toBe(false);
    const c221 = parseZipMemberUrl(officialRoute({ url: 'https://www.elegislation.gov.hk/hk/cap221!en' })!.url)!;
    expect(c221.zipUrl).toContain('cap_1_cap_300');
  });

  it('Islande : loi consolidée ou loi du journal officiel → même fichier du recueil', () => {
    const a = parseZipMemberUrl(officialRoute({ url: 'https://www.althingi.is/lagas/nuna/2021066.html' })!.url)!;
    const b = parseZipMemberUrl(officialRoute({ url: 'https://adverts.stjornartidindi.is/A_nr_66_2021.pdf' })!.url)!;
    expect(a.member.source).toBe(b.member.source);
    expect(a.member.test('2021066.html')).toBe(true);
    expect(officialRoute({ url: 'https://adverts.stjornartidindi.is/B_nr_466_2023.pdf' })).toBeNull();
  });

  it('Islande : la ligne d’édition du recueil ne compte pas', () => {
    const page = (edition: string) =>
      new TextEncoder().encode(
        `<html><body><p>Lagasafn. Íslensk lög ${edition}. Prenta í tveimur dálkum.</p><p>Skipalög 2021 nr. 66</p></body></html>`,
      );
    const v1 = icelandDecoder(page('1. október 2026. Útgáfa 158a'), 'text/html; charset=utf-8');
    const v2 = icelandDecoder(page('1. febrúar 2027. Útgáfa 158b'), 'text/html; charset=utf-8');
    expect(v1).toBe(v2);
    expect(v1).toContain('Skipalög 2021 nr. 66');
  });
});
