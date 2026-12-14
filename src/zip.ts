// Archives de données ouvertes (Hong Kong, Islande) : l'État publie tous ses
// textes dans un gros fichier zip. Plutôt que de tout télécharger chaque
// semaine (plus de 500 Mo pour Hong Kong), le robot lit la table des
// matières à la fin du zip, puis seulement le texte voulu, par des requêtes
// « Range » que ces serveurs acceptent.
//
// Une route officielle désigne un fichier du zip ainsi :
//   https://…/archive.zip#zip=<expression régulière du nom>&type=<content-type>

import { inflateRawSync } from 'node:zlib';
import type { FetchLike } from './check.ts';

export type ZipEntry = {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
};

/** Adresse d'un fichier dans un zip, pour une route officielle. */
export function zipMemberUrl(
  zipUrl: string,
  member: RegExp,
  contentType: string,
): string {
  const q = new URLSearchParams({ zip: member.source, type: contentType });
  return `${zipUrl}#${q.toString()}`;
}

/** Lit l'adresse d'un fichier de zip ; null pour une adresse ordinaire. */
export function parseZipMemberUrl(
  url: string,
): { zipUrl: string; member: RegExp; contentType: string } | null {
  const cut = url.indexOf('#');
  if (cut < 0) return null;
  const q = new URLSearchParams(url.slice(cut + 1));
  const zip = q.get('zip');
  if (!zip) return null;
  return {
    zipUrl: url.slice(0, cut),
    member: new RegExp(zip),
    contentType: q.get('type') ?? 'application/octet-stream',
  };
}

/** Table des matières d'un zip (répertoire central), à partir de sa fin. */
export function readCentralDirectory(
  tail: Uint8Array,
  totalSize: number,
): { entries: ZipEntry[] } | { cdOffset: number; cdSize: number } {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('fin de zip introuvable');
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const tailStart = totalSize - tail.length;
  if (cdOffset < tailStart) return { cdOffset, cdSize };
  return { entries: parseEntries(tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize)) };
}

export function parseEntries(cd: Uint8Array): ZipEntry[] {
  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const out: ZipEntry[] = [];
  let p = 0;
  while (p + 46 <= cd.length && view.getUint32(p, true) === 0x02014b50) {
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = new TextDecoder('utf-8').decode(
      cd.subarray(p + 46, p + 46 + nameLen),
    );
    out.push({ name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Données d'un fichier : en-tête local (30 octets + nom + extra) puis contenu. */
export function memberBytes(entry: ZipEntry, chunk: Uint8Array): Uint8Array {
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50)
    throw new Error('en-tête de fichier zip invalide');
  const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
  const data = chunk.subarray(start, start + entry.compressedSize);
  if (data.length < entry.compressedSize) throw new Error('fichier zip tronqué');
  if (entry.method === 0) return data;
  if (entry.method === 8) return new Uint8Array(inflateRawSync(data));
  throw new Error(`compression zip non lue (${entry.method})`);
}

/**
 * Réponse sans lecture partielle : son statut seul (403, 404, 5xx…). Un
 * serveur qui ignore « Range » enverrait tout le zip : on coupe et on rend
 * 406, que le robot classe « illisible ».
 */
async function refused(res: Response): Promise<number> {
  await res.body?.cancel();
  return res.status === 200 ? 406 : res.status;
}

const TAIL_BYTES = 1024 * 1024;
/** Marge pour l'en-tête local, dont la longueur « extra » n'est connue qu'à la lecture. */
const LOCAL_HEADER_ROOM = 64 * 1024;

/**
 * Enveloppe le fetch du robot : une adresse « #zip=… » est servie par des
 * lectures partielles du zip ; toute autre adresse passe telle quelle. Les
 * réponses refusées (403, 404…) sont rendues telles quelles, pour que le
 * robot les classe comme d'habitude. La table des matières est gardée le
 * temps du passage (plusieurs textes dans le même zip).
 */
export function zipFetch(fetchImpl: FetchLike): FetchLike {
  const dirs = new Map<string, Promise<ZipEntry[] | number>>();

  const range = (url: string, init: RequestInit, r: string): Promise<Response> =>
    fetchImpl(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Range: `bytes=${r}` },
    });

  const directory = (zipUrl: string, init: RequestInit) => {
    let d = dirs.get(zipUrl);
    if (!d) {
      d = (async (): Promise<ZipEntry[] | number> => {
        const res = await range(zipUrl, init, `-${TAIL_BYTES}`);
        if (res.status !== 206) return refused(res);
        const total = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]);
        if (!Number.isFinite(total)) throw new Error('taille du zip inconnue');
        const tail = new Uint8Array(await res.arrayBuffer());
        const cd = readCentralDirectory(tail, total);
        if ('entries' in cd) return cd.entries;
        const more = await range(zipUrl, init, `${cd.cdOffset}-${cd.cdOffset + cd.cdSize - 1}`);
        if (more.status !== 206) return refused(more);
        return parseEntries(new Uint8Array(await more.arrayBuffer()));
      })();
      dirs.set(zipUrl, d);
      d.catch(() => dirs.delete(zipUrl));
    }
    return d;
  };

  return async (url, init) => {
    const target = parseZipMemberUrl(url);
    if (!target) return fetchImpl(url, init);
    const dir = await directory(target.zipUrl, init);
    if (typeof dir === 'number') return new Response(null, { status: dir });
    const found = dir.filter((e) => target.member.test(e.name));
    if (found.length !== 1)
      return new Response(`fichier ${found.length ? 'en double' : 'absent'} dans le zip`, {
        status: 404,
      });
    const entry = found[0]!;
    const end = entry.localOffset + LOCAL_HEADER_ROOM + entry.compressedSize - 1;
    const res = await range(target.zipUrl, init, `${entry.localOffset}-${end}`);
    if (res.status !== 206) return new Response(null, { status: await refused(res) });
    const bytes = memberBytes(entry, new Uint8Array(await res.arrayBuffer()));
    return new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
      status: 200,
      headers: { 'content-type': target.contentType },
    });
  };
}
