import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { FetchLike } from '../src/check.ts';
import { officialRoute } from '../src/official.ts';
import { parseTarMemberUrl, tarFetch, tarMemberUrl } from '../src/tar.ts';

const LOVER = 'https://api.lovdata.no/v1/publicData/get/gjeldende-lover.tar.bz2';
const FORSKR = 'https://api.lovdata.no/v1/publicData/get/gjeldende-sentrale-forskrifter.tar.bz2';

/** Petite archive tar.bz2 faite avec la commande tar du système. */
function archive(): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), 'lov-'));
  mkdirSync(join(dir, 'nl'));
  writeFileSync(
    join(dir, 'nl', 'nl-19980626-047.xml'),
    '<!DOCTYPE html><html><body><h1>Småbåtloven</h1><p>§ 1 Formål</p></body></html>',
  );
  execFileSync('tar', ['-cjf', join(dir, 'a.tar.bz2'), '-C', dir, 'nl']);
  return new Uint8Array(readFileSync(join(dir, 'a.tar.bz2')));
}

function server(status = 200) {
  const bytes = archive();
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url);
    if (status !== 200) return new Response('non', { status });
    return new Response(bytes.slice(), { status: 200 });
  };
  return { fetchImpl, calls };
}

describe('Norvège (Lovdata)', () => {
  it('route les lois et règlements vers les jeux de données', () => {
    expect(officialRoute({ url: 'https://lovdata.no/dokument/NL/lov/1998-06-26-47' })?.url).toBe(
      tarMemberUrl(LOVER, 'nl/nl-19980626-047.xml', 'text/html; charset=utf-8'),
    );
    expect(
      parseTarMemberUrl(
        officialRoute({ url: 'https://lovdata.no/dokument/SF/forskrift/1995-05-08-409' })!.url,
      ),
    ).toEqual({
      archiveUrl: FORSKR,
      member: 'sf/sf-19950508-0409.xml',
      contentType: 'text/html; charset=utf-8',
    });
    expect(officialRoute({ url: 'https://lovdata.no/register/lover' })).toBeNull();
  });

  it('sort le texte, en ne téléchargeant l’archive qu’une fois', async () => {
    const { fetchImpl, calls } = server();
    const f = tarFetch(fetchImpl);
    const url = tarMemberUrl(LOVER, 'nl/nl-19980626-047.xml', 'text/html; charset=utf-8');
    const a = await f(url, {});
    const b = await f(url, {});
    expect(a.status).toBe(200);
    expect(a.headers.get('content-type')).toContain('text/html');
    expect(await a.text()).toContain('Småbåtloven');
    expect(await b.text()).toContain('§ 1 Formål');
    expect(calls).toEqual([LOVER]);
  });

  it('texte absent de l’archive : 404', async () => {
    const { fetchImpl } = server();
    const res = await tarFetch(fetchImpl)(
      tarMemberUrl(LOVER, 'nl/nl-20990101-001.xml', 'text/html'),
      {},
    );
    expect(res.status).toBe(404);
  });

  it('refus du serveur : son code est rendu tel quel', async () => {
    const { fetchImpl } = server(403);
    const res = await tarFetch(fetchImpl)(tarMemberUrl(LOVER, 'nl/x.xml', 'text/html'), {});
    expect(res.status).toBe(403);
  });
});

describe('accord écrit', () => {
  it('ne vaut que pour les jeux de données de Lovdata', async () => {
    const { writtenPermission, publishedApiRule } = await import('../src/check.ts');
    expect(writtenPermission(new URL(`${LOVER}#tar=nl/x.xml`))).toBe(true);
    expect(writtenPermission(new URL('https://api.lovdata.no/v1/other'))).toBe(false);
    expect(writtenPermission(new URL('https://lovdata.no/dokument/NL/lov/1998-06-26-47'))).toBe(false);
    // Rada : seulement les adresses décrites par la notice, avec le nom imposé.
    expect(publishedApiRule('https://data.rada.gov.ua/laws/show/4495-17.txt')?.userAgent).toBe('OpenData');
    expect(publishedApiRule('https://data.rada.gov.ua/open/main')).toBeNull();
    expect(publishedApiRule('https://zakon.rada.gov.ua/laws/show/4495-17')).toBeNull();
  });
});
