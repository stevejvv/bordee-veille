// Résumé d'un passage, en Markdown (journal GitHub Actions et console).

import type { RunTotals } from './ingest.ts';

export type ReportRow = {
  id: string;
  flag: string;
  title: string;
  url: string;
  outcome: 'read' | 'dead' | 'unreadable' | 'error';
  status: number | null;
  /** Format lu (pdf, html, text) ou raison de l'échec. */
  reason: string;
  chars: number;
  /** État en base après le contrôle (passage réel seulement). */
  state?: string;
  ingestError?: string;
};

const LABEL: Record<ReportRow['outcome'], string> = {
  read: 'lus',
  dead: 'liens morts',
  unreadable: 'non surveillés (site illisible)',
  error: 'erreurs passagères (réessayé lundi prochain)',
};

const cell = (s: string): string =>
  s.replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 120);

export function renderSummary(
  rows: ReportRow[],
  totals: RunTotals,
  dry: boolean,
): string {
  const lines: string[] = [];
  lines.push(`## Veille conformité${dry ? ' (essai, rien envoyé)' : ''}`);
  lines.push('');
  const by = (k: ReportRow['outcome']): ReportRow[] =>
    rows.filter((r) => r.outcome === k);
  const flags = new Set(rows.map((r) => r.flag));
  const readFlags = new Set(by('read').map((r) => r.flag));
  lines.push(
    `${rows.length} textes, ${flags.size} pavillons ; ${readFlags.size} pavillons ont au moins un texte lu.`,
  );
  lines.push('');
  for (const k of ['read', 'dead', 'unreadable', 'error'] as const)
    lines.push(`- ${by(k).length} ${LABEL[k]}`);
  if (!dry)
    lines.push(`- ${totals.changes} changements en attente de décision`);
  const formats = by('read').reduce<Record<string, number>>(
    (acc, r) => ({ ...acc, [r.reason]: (acc[r.reason] ?? 0) + 1 }),
    {},
  );
  lines.push(
    `- formats lus : ${
      Object.entries(formats)
        .map(([f, n]) => `${f} ${n}`)
        .join(', ') || 'aucun'
    }`,
  );
  const noRead = [...flags].filter((f) => !readFlags.has(f)).sort();
  if (noRead.length > 0)
    lines.push(`- pavillons sans aucun texte lu : ${noRead.join(', ')}`);
  const problems = rows.filter((r) => r.outcome !== 'read' || r.ingestError);
  if (problems.length > 0) {
    lines.push('');
    lines.push('| Pavillon | Texte | Résultat | Raison |');
    lines.push('|---|---|---|---|');
    for (const r of problems) {
      lines.push(
        `| ${r.flag} | ${cell(r.title)} | ${r.ingestError ? 'envoi refusé' : r.outcome} | ${cell(r.ingestError ?? r.reason)} |`,
      );
    }
  }
  return lines.join('\n');
}
