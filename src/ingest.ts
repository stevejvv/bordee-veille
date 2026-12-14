// Client de l'Edge Function veille_ingest : le robot n'a que son secret,
// aucune clé de la base.

export type Reference = {
  id: string;
  ref_hash: string | null;
  state: string;
  /** Dernier contrôle (ISO), donné par le serveur depuis la migration 066. */
  checked_at?: string | null;
};

export type IngestCheck = {
  id: string;
  flag: string;
  title: string;
  url: string;
  outcome: 'read' | 'dead' | 'unreadable';
  http_status: number | null;
  hash?: string;
  text?: string;
};

export type IngestResult = { id: string; state?: string; error?: string };

export type RunTotals = {
  texts: number;
  changes: number;
  dead: number;
  unreadable: number;
  errors: number;
};

export type Ingest = {
  start(
    trigger: 'cron' | 'manual',
  ): Promise<{ run: number; references: Reference[] }>;
  record(checks: IngestCheck[]): Promise<IngestResult[]>;
  finish(
    run: number,
    status: 'ok' | 'partial' | 'failed',
    totals: RunTotals,
    log: Record<string, unknown>,
  ): Promise<void>;
};

/** Au plus 25 contrôles et ~4 Mo par appel. */
export const BATCH_CHECKS = 25;
export const BATCH_BYTES = 4_000_000;

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

export function createIngest(
  url: string,
  secret: string,
  fetchImpl: typeof fetch = fetch,
): Ingest {
  async function call<T>(body: Record<string, unknown>): Promise<T> {
    let last = '';
    for (let i = 0; i < 3; i++) {
      if (i > 0) await sleep(5_000 * i);
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-veille-secret': secret,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
      const txt = await res.text();
      if (res.ok) return JSON.parse(txt) as T;
      last = `veille_ingest ${String(body.action)} : HTTP ${res.status} ${txt.slice(0, 300)}`;
      // 4xx : la requête est fautive, la renvoyer ne changera rien.
      if (res.status < 500) break;
    }
    throw new Error(last);
  }
  return {
    start: (trigger) => call({ action: 'start', trigger }),
    record: async (checks) =>
      (await call<{ results: IngestResult[] }>({ action: 'record', checks }))
        .results,
    finish: async (run, status, totals, log) => {
      await call({ action: 'finish', run, status, ...totals, log });
    },
  };
}

/** Coupe une liste de contrôles en lots acceptés par la fonction. */
export function batches(checks: IngestCheck[]): IngestCheck[][] {
  const out: IngestCheck[][] = [];
  let cur: IngestCheck[] = [];
  let bytes = 0;
  for (const c of checks) {
    const size = (c.text?.length ?? 0) * 3 + 600;
    if (
      cur.length > 0 &&
      (cur.length >= BATCH_CHECKS || bytes + size > BATCH_BYTES)
    ) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(c);
    bytes += size;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}
