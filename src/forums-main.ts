// Bordée — veille des forums (canal C, lot F1).
//
// Deux fois par semaine, lit les pages de liste des forums pilotes
// (src/forums/sources.ts), garde les sujets dont le titre touche à ce que fait
// Bordée (src/forums/triage.ts) et les envoie à l'Edge Function forums_ingest.
// Ils apparaissent dans bordee.app/admin, Contenu › Idées de pages.
//
// Lecture seule : aucun compte, aucun message posté, aucun pseudo gardé,
// robots.txt respecté, une page anti-robot n'est jamais contournée.
//
// Usage :
//   node src/forums-main.ts --dry-run [--only hisse-et-oh,pneuboat]
//   VEILLE_INGEST_URL=… VEILLE_INGEST_SECRET=… node src/forums-main.ts [--trigger manual]

import { appendFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createSite, fetchPage, type FetchLike, type Site } from './check.ts';
import { extractTopics } from './forums/listing.ts';
import { FORUMS, type ForumSource } from './forums/sources.ts';
import { themesOf, type Theme } from './forums/triage.ts';

export type ForumQuestion = { url: string; title: string; themes: Theme[] };

export type ForumResult = {
  key: string;
  name: string;
  url: string;
  lang: string;
  flags: string[];
  outcome: 'read' | 'partial' | 'unreadable' | 'dead' | 'error';
  http_status: number | null;
  reason: string | null;
  /** Sujets vus sur les pages lues. */
  seen: number;
  questions: ForumQuestion[];
};

export const MAX_QUESTIONS = 200;

/** Lit un forum : toutes ses pages de liste, puis le tri. */
export async function readForum(
  forum: ForumSource,
  sites: Map<string, Site>,
  fetchImpl: FetchLike = fetch,
): Promise<ForumResult> {
  const topics = new Map<string, string>();
  let read = 0;
  let failure: {
    kind: 'unreadable' | 'dead' | 'error';
    status: number | null;
    reason: string;
  } | null = null;
  let status: number | null = null;
  for (const page of forum.listings) {
    const origin = new URL(page).origin;
    const site = sites.get(origin) ?? createSite(origin);
    sites.set(origin, site);
    const out = await fetchPage(site, page, fetchImpl);
    if (out.kind !== 'read') {
      failure ??= {
        kind: out.kind,
        status: out.status,
        reason: `${page} : ${out.reason}`,
      };
      continue;
    }
    read++;
    status = out.status;
    for (const t of extractTopics(out.html, page, forum))
      if (!topics.has(t.url)) topics.set(t.url, t.title);
  }
  const questions: ForumQuestion[] = [];
  for (const [url, title] of topics) {
    const themes = themesOf(title, forum.lang);
    if (themes.length > 0 && questions.length < MAX_QUESTIONS)
      questions.push({ url, title, themes });
  }
  const base = {
    key: forum.key,
    name: forum.name,
    url: forum.url,
    lang: forum.lang,
    flags: forum.flags,
  };
  if (read === 0 && failure)
    return {
      ...base,
      outcome: failure.kind,
      http_status: failure.status,
      reason: failure.reason,
      seen: 0,
      questions: [],
    };
  // Une page lue sans aucun sujet : la forme du forum a changé, à signaler.
  if (topics.size === 0)
    return {
      ...base,
      outcome: 'unreadable',
      http_status: status,
      reason: 'aucun sujet reconnu sur les pages lues',
      seen: 0,
      questions: [],
    };
  return {
    ...base,
    outcome: failure ? 'partial' : 'read',
    http_status: status,
    reason: failure ? failure.reason : null,
    seen: topics.size,
    questions,
  };
}

export function selectForums(only: string | undefined): ForumSource[] {
  if (!only) return [...FORUMS];
  const keys = new Set(
    only
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return FORUMS.filter((f) => keys.has(f.key));
}

/** Adresse de forums_ingest, déduite de celle de veille_ingest (même projet, même secret). */
export const ingestUrl = (veilleIngestUrl: string): string =>
  veilleIngestUrl.replace(/\/veille_ingest\/?$/, '/forums_ingest');

export function renderSummary(results: ForumResult[], sent: string): string {
  const lines = [
    '## Veille des forums',
    '',
    sent,
    '',
    '| Forum | Résultat | Sujets vus | Gardés |',
    '|---|---|---|---|',
  ];
  for (const r of results)
    lines.push(
      `| ${r.name} | ${r.outcome}${r.reason ? ` (${r.reason.slice(0, 100)})` : ''} | ${r.seen} | ${r.questions.length} |`,
    );
  for (const r of results) {
    if (r.questions.length === 0) continue;
    lines.push('', `### ${r.name}`, '');
    for (const q of r.questions)
      lines.push(
        `- [${q.themes.join(', ')}] ${q.title.replace(/[[\]|]/g, ' ')}`,
      );
  }
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      only: { type: 'string' },
      trigger: { type: 'string', default: 'cron' },
      report: { type: 'string', default: 'forums-report.json' },
    },
  });
  const dry = values['dry-run'] === true;
  const forums = selectForums(values.only);
  if (forums.length === 0) throw new Error('--only : aucun forum connu');
  const sites = new Map<string, Site>();
  const results: ForumResult[] = [];
  // Un forum après l'autre : quelques pages seulement, aucune raison de presser.
  for (const f of forums) results.push(await readForum(f, sites));

  let sent = 'Essai : rien envoyé.';
  if (!dry) {
    const url = process.env.VEILLE_INGEST_URL;
    const secret = process.env.VEILLE_INGEST_SECRET;
    if (!url || !secret)
      throw new Error(
        'VEILLE_INGEST_URL et VEILLE_INGEST_SECRET requis (ou --dry-run)',
      );
    const res = await fetch(ingestUrl(url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-veille-secret': secret,
      },
      body: JSON.stringify({
        trigger: values.trigger === 'manual' ? 'manual' : 'cron',
        forums: results,
      }),
      signal: AbortSignal.timeout(120_000),
    });
    const txt = await res.text();
    if (!res.ok)
      throw new Error(
        `forums_ingest : HTTP ${res.status} ${txt.slice(0, 300)}`,
      );
    const body = JSON.parse(txt) as { nouvelles?: number; connues?: number };
    sent = `Envoyé : ${body.nouvelles ?? 0} nouvelles questions, ${body.connues ?? 0} déjà connues.`;
  }
  const summary = renderSummary(results, sent);
  writeFileSync(
    values.report ?? 'forums-report.json',
    JSON.stringify(results, null, 2),
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
  // Tous les forums en échec : le passage est en erreur (visible dans Actions).
  if (results.every((r) => r.outcome !== 'read' && r.outcome !== 'partial'))
    process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
