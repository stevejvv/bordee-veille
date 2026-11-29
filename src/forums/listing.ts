// Page de liste d'un forum → sujets (adresse + titre). Aucun auteur, aucun
// message : seulement le titre public du sujet et son lien.

import { parse } from 'node-html-parser';

import type { ForumSource } from './sources.ts';

export type Topic = { url: string; title: string };

export const MAX_TITLE = 200;

const clean = (s: string): string =>
  s
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f]|\p{Cs}/gu, ' ')
    .replace(/[  -​  　﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Les sujets d'une page de liste, sans doublon, dans l'ordre de la page. */
export function extractTopics(
  html: string,
  pageUrl: string,
  forum: ForumSource,
): Topic[] {
  const root = parse(html, { comment: false });
  const origin = new URL(forum.url).origin;
  const byUrl = new Map<string, string>();
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href');
    if (!href) continue;
    let u: URL;
    try {
      u = new URL(href, pageUrl);
    } catch {
      continue;
    }
    // Hisse et Oh sert les mêmes sujets sur deux domaines : un seul gardé.
    const sameSite =
      u.hostname === new URL(pageUrl).hostname || u.origin === origin;
    if (!sameSite || !forum.thread.test(u.pathname)) continue;
    let title = clean(a.text);
    if (forum.stripTitle) title = title.replace(forum.stripTitle, '').trim();
    if (title.length < 6 || (forum.skipTitle && forum.skipTitle.test(title)))
      continue;
    const url = `${origin}${u.pathname}`;
    const known = byUrl.get(url);
    // Le titre le plus long : certaines listes répètent le lien en version courte.
    if (known === undefined || title.length > known.length)
      byUrl.set(url, title.slice(0, MAX_TITLE));
  }
  return [...byUrl].map(([url, title]) => ({ url, title }));
}
