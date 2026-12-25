// Bordée — robot de veille conformité (canal R, lot R1).
//
// Relit les textes de docs/normes/textes-surveilles.json (registre généré
// par build-registry.mjs, source de vérité dans git) et envoie ce qu'il a lu
// à l'Edge Function veille_ingest, qui calcule le diff contre la référence et
// ouvre au plus une alerte par texte. Steve tranche dans bordee.app/admin,
// onglet Conformité.
//
// Usage :
//   node src/main.ts --dry-run [--only CH,ch-yachts…] [--out dossier]
//       lit tout sans rien envoyer, écrit le rapport (et les textes avec --out)
//   VEILLE_INGEST_URL=… VEILLE_INGEST_SECRET=… node src/main.ts [--trigger manual]
//       passage réel ; --test-change <id> ajoute une ligne à ce texte pour
//       vérifier qu'une alerte s'ouvre (à classer ensuite « Fausse alerte »).
//
// Politesse : robot identifié (USER_AGENT), robots.txt respecté, au plus
// SITES_IN_PARALLEL sites à la fois, une requête à la fois par site, 3 s
// au moins entre deux requêtes d'un même site (plus si Crawl-delay).

import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  checkText,
  checkUrl,
  createSite,
  type FetchLike,
  type Outcome,
  type RegistryText,
  sha256,
  type Site,
  USER_AGENT,
} from './check.ts';
import {
  batches,
  createIngest,
  type IngestCheck,
  type IngestResult,
  type Reference,
  type RunTotals,
} from './ingest.ts';
import { officialRoute } from './official.ts';
import { nyFetch } from './ny.ts';
import { nzFetch } from './nz.ts';
import { tarFetch } from './tar.ts';
import { zipFetch } from './zip.ts';
import { renderSummary, type ReportRow } from './report.ts';

export const SITES_IN_PARALLEL = 4;
export const TEST_CHANGE_LINE =
  '[Essai du robot Bordée : ligne ajoutée pour vérifier l’alerte, à classer « Fausse alerte »]';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const REGISTRY = join(ROOT, 'docs', 'normes', 'textes-surveilles.json');

type Registry = { texts: RegistryText[] };

/**
 * Regroupe par site : chaque site est relu en file, plusieurs sites en
 * parallèle. Un texte lu par un accès officiel compte pour le site de cet accès.
 */
export function bySite(texts: RegistryText[]): Map<string, RegistryText[]> {
  const out = new Map<string, RegistryText[]>();
  for (const t of texts) {
    const route = officialRoute(t);
    const origin = new URL(route ? route.url : t.url).origin;
    out.set(origin, [...(out.get(origin) ?? []), t]);
  }
  return out;
}

export function selectTexts(
  all: RegistryText[],
  only: string | undefined,
): RegistryText[] {
  if (!only) return all;
  const keys = new Set(
    only
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return all.filter((t) => keys.has(t.flag) || keys.has(t.id));
}

/** Rattrapage : les textes jamais lus, ou non lus au dernier passage. */
export function toCatchUp(
  texts: RegistryText[],
  refs: Map<string, Reference>,
  now: Date = new Date(),
): RegistryText[] {
  // Le robot du serveur ne passe pas toujours avant le Mac (GitHub lance la
  // tâche du lundi avec des heures de retard) : le Mac relit donc tout texte
  // qui n'a pas été lu avec succès depuis CATCH_UP_DAYS jours, en plus des
  // textes jamais lus, illisibles ou au lien mort.
  const limit = now.getTime() - CATCH_UP_DAYS * 86_400_000;
  return texts.filter((t) => {
    const ref = refs.get(t.id);
    if (!ref || !READ_STATES.has(ref.state)) return true;
    const at = ref.checked_at ? Date.parse(ref.checked_at) : Number.NaN;
    return Number.isNaN(at) || at < limit;
  });
}

/** États d'un texte lu avec succès. */
const READ_STATES: ReadonlySet<string> = new Set(['ok', 'changement', 'a_corriger']);
/** Une lecture réussie plus récente que ça dispense le Mac de relire. */
const CATCH_UP_DAYS = 5;

/** Contrôle → message pour veille_ingest (texte omis s'il est identique à la référence). */
export function toIngest(
  t: RegistryText,
  o: Outcome,
  ref: Reference | undefined,
): IngestCheck | null {
  const base = {
    id: t.id,
    flag: t.flag,
    title: t.title.slice(0, 300),
    url: t.url,
  };
  if (o.kind === 'error') return null;
  if (o.kind !== 'read')
    return { ...base, outcome: o.kind, http_status: o.status };
  const same = ref?.ref_hash === o.hash;
  return {
    ...base,
    outcome: 'read',
    http_status: o.status,
    hash: o.hash,
    ...(same ? {} : { text: o.text }),
  };
}

/**
 * Lit un texte, par l'accès officiel s'il en a un. La page du registre sert
 * de repli, sans jamais créer de fausse alerte : elle n'est retenue que si
 * elle donne le texte de référence, ou si l'accès officiel a échoué sur un
 * texte encore jamais lu.
 */
export async function readText(
  t: RegistryText,
  site: Site,
  refHash: string | null,
  pageSite: (origin: string) => Site,
  fetchImpl: FetchLike = fetch,
): Promise<{ outcome: Outcome; via: string | null }> {
  const route = officialRoute(t);
  if (!route)
    return { outcome: await checkText(site, t, fetchImpl), via: null };
  const api = await checkUrl(site, route.url, fetchImpl, route.decoder);
  if (api.kind === 'read' && (refHash === null || api.hash === refHash))
    return { outcome: api, via: route.via };
  const page = await checkText(pageSite(new URL(t.url).origin), t, fetchImpl);
  if (
    page.kind === 'read' &&
    (page.hash === refHash || (api.kind !== 'read' && refHash === null))
  )
    return { outcome: page, via: null };
  return { outcome: api, via: route.via };
}

/**
 * Garde en mémoire, le temps d'un passage, les gros fichiers de données
 * partagés par plusieurs textes (un titre entier du CFR) : un seul
 * téléchargement par semaine au lieu d'un par texte.
 */
export function memoFetch(
  fetchImpl: FetchLike,
  shared: (url: string) => boolean,
): FetchLike {
  const kept = new Map<
    string,
    Promise<{ status: number; headers: [string, string][]; body: ArrayBuffer }>
  >();
  return async (url, init) => {
    if (!shared(url)) return fetchImpl(url, init);
    let entry = kept.get(url);
    if (!entry) {
      entry = fetchImpl(url, init).then(async (res) => ({
        status: res.status,
        headers: [...res.headers.entries()],
        body: await res.arrayBuffer(),
      }));
      kept.set(url, entry);
      entry.catch(() => kept.delete(url));
    }
    const e = await entry;
    return new Response(e.body.slice(0), {
      status: e.status,
      headers: e.headers,
    });
  };
}

async function pool<T>(
  items: T[],
  size: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runners = Array.from(
    { length: Math.min(size, items.length) },
    async () => {
      while (next < items.length) {
        const item = items[next++] as T;
        await work(item);
      }
    },
  );
  await Promise.all(runners);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      only: { type: 'string' },
      out: { type: 'string' },
      trigger: { type: 'string', default: 'cron' },
      'test-change': { type: 'string' },
      // Passage de rattrapage (Mac de Steve, lundi matin) : seulement les
      // textes que le passage de la nuit n'a pas pu lire.
      rattrapage: { type: 'boolean', default: false },
      // Pages en JavaScript affichées par Chrome (Mac seulement).
      navigateur: { type: 'boolean', default: false },
      report: { type: 'string', default: 'veille-report.json' },
      registry: { type: 'string', default: REGISTRY },
    },
  });
  const dry = values['dry-run'] === true;
  const trigger = values.trigger === 'manual' ? 'manual' : 'cron';
  const registry = await loadRegistry(values.registry ?? REGISTRY);
  let texts = selectTexts(
    registry.texts.filter((t) => t.url),
    values.only,
  );
  const testChange = values['test-change'];
  if (testChange && !texts.some((t) => t.id === testChange))
    throw new Error(`--test-change : texte inconnu ${testChange}`);

  const ingest = dry
    ? null
    : createIngest(env('VEILLE_INGEST_URL'), env('VEILLE_INGEST_SECRET'));
  const started = ingest
    ? await ingest.start(trigger)
    : { run: 0, references: [] as Reference[] };
  const refs = new Map(started.references.map((r) => [r.id, r]));
  if (values.rattrapage && ingest) texts = toCatchUp(texts, refs);
  const renderer = values.navigateur
    ? await (await import('./browser.ts')).createRenderer()
    : null;
  const worthRendering = renderer
    ? (await import('./browser.ts')).worthRendering
    : () => false;
  console.log(
    `${USER_AGENT} : ${texts.length} textes, ${bySite(texts).size} sites${dry ? ' (essai, rien envoyé)' : `, passage n° ${started.run}`}`,
  );

  const rows: ReportRow[] = [];
  const pending: IngestCheck[] = [];
  let sending: Promise<void> = Promise.resolve();
  const states = new Map<string, IngestResult>();

  const flush = (force: boolean): void => {
    if (!ingest) return;
    const ready = batches(pending.splice(0));
    const keep =
      !force && ready.length > 0 && (ready.at(-1) as IngestCheck[]).length < 25
        ? (ready.pop() as IngestCheck[])
        : [];
    pending.push(...keep);
    for (const b of ready) {
      sending = sending.then(async () => {
        try {
          for (const r of await ingest.record(b)) states.set(r.id, r);
        } catch (e) {
          for (const c of b)
            states.set(c.id, {
              id: c.id,
              error: e instanceof Error ? e.message : String(e),
            });
        }
      });
    }
  };

  const sites = [...bySite(texts).entries()];
  const fetchShared = memoFetch(nyFetch(nzFetch(tarFetch(zipFetch(fetch)))), (url) =>
    url.startsWith('https://www.govinfo.gov/bulkdata/'),
  );
  const pageSites = new Map<string, Site>();
  const pageSite = (origin: string): Site => {
    const known = pageSites.get(origin);
    if (known) return known;
    const created = createSite(origin);
    pageSites.set(origin, created);
    return created;
  };
  let done = 0;
  try {
    await walk();
  } catch (e) {
    // Le passage s'arrête : il est noté « échoué » plutôt que laissé en cours.
    const message = e instanceof Error ? e.message : String(e);
    if (ingest)
      await ingest.finish(
        started.run,
        'failed',
        { texts: 0, changes: 0, dead: 0, unreadable: 0, errors: 1 },
        { fatal: message.slice(0, 500) },
      );
    throw e;
  } finally {
    // Chrome fermé dans tous les cas : sinon node ne s'arrête jamais.
    await closeQuietly(renderer);
  }

  async function walk(): Promise<void> {
    await pool(sites, SITES_IN_PARALLEL, async ([origin, list]) => {
      const site = createSite(origin);
      for (const t of list) {
        // Une erreur sur un texte (connexion coupée en pleine lecture :
        // « terminated ») ne doit pas arrêter tout le passage.
        let read: { outcome: Outcome; via: string | null };
        try {
          read = await readText(
            t,
            site,
            refs.get(t.id)?.ref_hash ?? null,
            pageSite,
            fetchShared,
          );
        } catch (e) {
          read = { outcome: errorOutcome(e), via: null };
        }
        let o = read.outcome;
        if (renderer && worthRendering(o)) {
          await new Promise((r) => setTimeout(r, 3_000));
          try {
            o = await renderer.render(t.url);
          } catch (e) {
            o = errorOutcome(e);
          }
          if (o.kind === 'read') read.via = 'Chrome du Mac';
        }
        if (o.kind === 'read' && t.id === testChange) {
          const text = `${o.text}\n${TEST_CHANGE_LINE}`;
          o = { ...o, text, hash: sha256(text) };
        }
        rows.push({
          id: t.id,
          flag: t.flag,
          title: t.title,
          url: t.url,
          outcome: o.kind,
          status: o.status,
          reason:
            o.kind === 'read'
              ? read.via
                ? `${o.format}, ${read.via}`
                : o.format
              : read.via
                ? `${o.reason} (${read.via})`
                : o.reason,
          chars: o.kind === 'read' ? o.text.length : 0,
        });
        if (values.out && o.kind === 'read') {
          mkdirSync(values.out, { recursive: true });
          writeFileSync(join(values.out, `${t.id}.txt`), o.text);
        }
        const msg = toIngest(t, o, refs.get(t.id));
        if (msg) pending.push(msg);
        flush(false);
        done++;
        if (done % 25 === 0) console.log(`  ${done}/${texts.length}`);
      }
    });
    flush(true);
    await sending;
  }

  for (const r of rows) {
    const s = states.get(r.id);
    if (s?.state) r.state = s.state;
    if (s?.error) r.ingestError = s.error;
  }
  const totals: RunTotals = {
    texts: rows.filter((r) => r.outcome !== 'error' && !r.ingestError).length,
    changes: rows.filter((r) => r.state === 'changement').length,
    dead: rows.filter((r) => r.outcome === 'dead').length,
    unreadable: rows.filter((r) => r.outcome === 'unreadable').length,
    errors: rows.filter((r) => r.outcome === 'error' || r.ingestError).length,
  };
  const status =
    totals.errors === 0 ? 'ok' : totals.texts === 0 ? 'failed' : 'partial';
  const errorsLog = rows
    .filter((r) => r.outcome === 'error' || r.ingestError)
    .map((r) => ({ id: r.id, reason: r.ingestError ?? r.reason }))
    .slice(0, 200);
  if (ingest)
    await ingest.finish(started.run, status, totals, {
      errors: errorsLog,
      test_change: testChange ?? null,
    });

  rows.sort((a, b) => a.flag.localeCompare(b.flag) || a.id.localeCompare(b.id));
  writeFileSync(
    values.report ?? 'veille-report.json',
    JSON.stringify({ run: started.run, dry, totals, status, rows }, null, 2),
  );
  const summary = renderSummary(rows, totals, dry);
  console.log(summary);
  const stepSummary = process.env.GITHUB_STEP_SUMMARY;
  if (stepSummary) appendFileSync(stepSummary, `${summary}\n`);
  if (status === 'failed') process.exitCode = 1;
}

/** Liste des textes : fichier du dépôt, ou adresse (https://bordee.app/veille/textes-surveilles.json). */
export async function loadRegistry(
  source: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Registry> {
  if (!/^https?:\/\//.test(source))
    return JSON.parse(readFileSync(source, 'utf8')) as Registry;
  const res = await fetchImpl(source, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok)
    throw new Error(
      `liste des textes illisible : HTTP ${res.status} ${source}`,
    );
  const data = (await res.json()) as Partial<Registry>;
  if (!Array.isArray(data.texts) || data.texts.length === 0)
    throw new Error(`liste des textes vide : ${source}`);
  return { texts: data.texts };
}

/** Erreur imprévue sur un texte : erreur passagère, réessayée la semaine suivante. */
export function errorOutcome(e: unknown): Outcome {
  const message = e instanceof Error ? e.message : String(e);
  return {
    kind: 'error',
    status: null,
    reason: (message.split('\n')[0] ?? 'erreur').slice(0, 200),
  };
}

/** Ferme le navigateur sans bloquer plus de 15 s ni lever d'erreur. */
export async function closeQuietly(
  renderer: { close(): Promise<void> } | null,
): Promise<void> {
  if (!renderer) return;
  await Promise.race([
    renderer.close().catch(() => undefined),
    new Promise((r) => setTimeout(r, 15_000).unref()),
  ]);
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`variable ${name} manquante`);
  return v;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
