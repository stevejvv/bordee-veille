// Lecture de robots.txt (RFC 9309) : groupe le plus précis pour notre robot,
// sinon « * » ; règle la plus longue gagnante, Allow l'emporte à égalité.

export type Robots = {
  allowed(path: string): boolean;
  crawlDelaySeconds: number | null;
};

type Rule = { allow: boolean; pattern: string };
type Group = { agents: string[]; rules: Rule[]; crawlDelay: number | null };

export const ALLOW_ALL: Robots = {
  allowed: () => true,
  crawlDelaySeconds: null,
};

function parseGroups(txt: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = (m[1] as string).toLowerCase();
    const value = (m[2] as string).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelay: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === 'allow' || key === 'disallow') {
      // « Disallow: » vide = tout permis : aucune règle.
      if (value !== '')
        current.rules.push({ allow: key === 'allow', pattern: value });
    } else if (key === 'crawl-delay') {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return groups;
}

function toRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/** robots.txt → règles pour l'agent `agent` (ex. « bordeeveille »). */
export function parseRobots(txt: string, agent: string): Robots {
  const groups = parseGroups(txt);
  const token = agent.toLowerCase();
  const mine = groups.filter((g) =>
    g.agents.some((a) => a !== '*' && token.startsWith(a)),
  );
  const chosen =
    mine.length > 0 ? mine : groups.filter((g) => g.agents.includes('*'));
  const rules = chosen
    .flatMap((g) => g.rules)
    .map((r) => ({ ...r, re: toRegExp(r.pattern) }));
  const delays = chosen
    .map((g) => g.crawlDelay)
    .filter((d): d is number => d !== null);
  return {
    allowed(path: string): boolean {
      let best: { allow: boolean; len: number } | null = null;
      for (const r of rules) {
        if (!r.re.test(path)) continue;
        const len = r.pattern.length;
        if (!best || len > best.len || (len === best.len && r.allow))
          best = { allow: r.allow, len };
      }
      return best ? best.allow : true;
    },
    crawlDelaySeconds: delays.length > 0 ? Math.max(...delays) : null,
  };
}
