// Archives tar.bz2 de données ouvertes (Norvège) : Lovdata publie chaque
// nuit toutes les lois en vigueur (≈ 6 Mo) et tous les règlements centraux
// (≈ 22 Mo), consolidés, en deux fichiers. Lovdata nous a écrit le
// 16/12/2026 que c'est l'accès à utiliser. Le robot télécharge chaque
// archive une seule fois par passage, puis en sort le texte voulu avec la
// commande tar du système (présente sur le serveur GitHub et sur le Mac).
//
// Une route officielle désigne un fichier de l'archive ainsi :
//   https://…/archive.tar.bz2#tar=<chemin dans l'archive>&type=<content-type>

import { spawn } from 'node:child_process';

import type { FetchLike } from './check.ts';

/** Adresse d'un fichier dans une archive tar.bz2, pour une route officielle. */
export function tarMemberUrl(archiveUrl: string, member: string, contentType: string): string {
  const q = new URLSearchParams({ tar: member, type: contentType });
  return `${archiveUrl}#${q.toString()}`;
}

/** Lit l'adresse d'un fichier d'archive ; null pour une adresse ordinaire. */
export function parseTarMemberUrl(
  url: string,
): { archiveUrl: string; member: string; contentType: string } | null {
  const cut = url.indexOf('#');
  if (cut < 0) return null;
  const q = new URLSearchParams(url.slice(cut + 1));
  const member = q.get('tar');
  if (!member) return null;
  return {
    archiveUrl: url.slice(0, cut),
    member,
    contentType: q.get('type') ?? 'application/octet-stream',
  };
}

/** Sort un fichier d'une archive tar.bz2 ; null s'il n'y est pas. */
export function extractMember(archive: Uint8Array, member: string): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const tar = spawn('tar', ['-xjOf', '-', member], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    tar.stdout.on('data', (c: Buffer) => out.push(c));
    tar.stderr.on('data', (c: Buffer) => (err += c.toString()));
    tar.on('error', reject);
    tar.on('close', (code) => {
      if (code === 0) return resolve(new Uint8Array(Buffer.concat(out)));
      if (/not found|Not found in archive/i.test(err)) return resolve(null);
      reject(new Error(`tar : ${err.trim().split('\n')[0] || `code ${code}`}`));
    });
    tar.stdin.on('error', () => undefined);
    tar.stdin.end(archive);
  });
}

/**
 * Résout les adresses « fichier d'archive » : l'archive est téléchargée une
 * fois par passage (gardée en mémoire), le texte en est extrait à chaque
 * demande. Une adresse ordinaire passe telle quelle.
 */
export function tarFetch(fetchImpl: FetchLike): FetchLike {
  const archives = new Map<string, Promise<Uint8Array | number>>();

  const archive = (url: string, init: RequestInit) => {
    let a = archives.get(url);
    if (!a) {
      a = (async () => {
        const res = await fetchImpl(url, init);
        if (!res.ok) {
          await res.body?.cancel();
          return res.status;
        }
        return new Uint8Array(await res.arrayBuffer());
      })();
      archives.set(url, a);
      a.catch(() => archives.delete(url));
    }
    return a;
  };

  return async (url, init) => {
    const target = parseTarMemberUrl(url);
    if (!target) return fetchImpl(url, init);
    const bytes = await archive(target.archiveUrl, init);
    if (typeof bytes === 'number') return new Response(null, { status: bytes });
    const member = await extractMember(bytes, target.member);
    if (!member)
      return new Response('fichier absent de l’archive', { status: 404 });
    return new Response(new Blob([member as Uint8Array<ArrayBuffer>]), {
      status: 200,
      headers: { 'content-type': target.contentType },
    });
  };
}
