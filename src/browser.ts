// Lecture des pages faites en JavaScript, sur le Mac de Steve seulement
// (passage de rattrapage du lundi, option --navigateur) : Chrome sans
// fenêtre affiche la page, puis le robot en lit le texte comme d'habitude.
//
// Ce n'est jamais un moyen de passer un blocage : robots.txt est lu avant
// (checkUrl), un site qui répond 403/429 n'est pas rouvert, et une page de
// défi anti-robot (Cloudflare, captcha…) reste « non surveillée ».

import { chromium, type Browser } from 'playwright-core';

import { type Outcome, sha256, USER_AGENT } from './check.ts';
import { htmlText, looksBlocked, MIN_TEXT, normalize } from './extract.ts';

/** Marques d'une page de défi anti-robot : on s'arrête là. */
const CHALLENGE =
  /cf-chl|cf_chl|captcha|turnstile|incapsula|_incapsula_resource|datadome|perimeterx|px-captcha|just a moment|checking your browser|verify you are human/i;

/**
 * Page de défi : une marque de défi ET presque pas de texte. Un site
 * protégé peut charger un script de détection sur toutes ses pages, ou
 * avoir un captcha dans un formulaire de contact : la page reste lisible.
 */
export function isChallenge(html: string): boolean {
  if (!CHALLENGE.test(html)) return false;
  return normalize(htmlText(html)).length < 3000;
}

/** Lecture refusée par le robot simple, qu'un navigateur peut faire honnêtement. */
export function worthRendering(o: Outcome): boolean {
  return (
    o.kind === 'unreadable' &&
    o.status !== null &&
    o.status >= 200 &&
    o.status < 300 &&
    /presque vide|JavaScript obligatoire/.test(o.reason)
  );
}

export type Renderer = {
  render(url: string): Promise<Outcome>;
  close(): Promise<void>;
};

/** Chrome installé sur le Mac (pas de navigateur téléchargé). */
export async function createRenderer(
  launch: () => Promise<Browser> = () =>
    // Chrome du Mac ; CHROME_PATH pour un autre Chromium (essais).
    process.env.CHROME_PATH
      ? chromium.launch({
          executablePath: process.env.CHROME_PATH,
          headless: true,
        })
      : chromium.launch({ channel: 'chrome', headless: true }),
): Promise<Renderer> {
  const browser = await launch();
  const context = await browser.newContext({
    userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 ${USER_AGENT}`,
    javaScriptEnabled: true,
  });
  return {
    async render(url) {
      const page = await context.newPage();
      try {
        const res = await page.goto(url, {
          waitUntil: 'networkidle',
          timeout: 60_000,
        });
        const status = res?.status() ?? null;
        const first = (await res?.text().catch(() => '')) ?? '';
        if (status !== null && status >= 400)
          return {
            kind: 'unreadable',
            status,
            reason: `le site refuse (HTTP ${status})`,
          };
        if (isChallenge(first))
          return {
            kind: 'unreadable',
            status,
            reason: 'page anti-robot : non contournée',
          };
        const html = await page.content();
        if (isChallenge(html))
          return {
            kind: 'unreadable',
            status,
            reason: 'page anti-robot : non contournée',
          };
        const text = normalize(htmlText(html));
        if (looksBlocked(text) || text.length < MIN_TEXT)
          return {
            kind: 'unreadable',
            status,
            reason: 'page presque vide, même affichée',
          };
        return {
          kind: 'read',
          status: status ?? 200,
          hash: sha256(text),
          text,
          format: 'html',
        };
      } catch (e) {
        return {
          kind: 'error',
          status: null,
          reason:
            e instanceof Error
              ? (e.message.split('\n')[0] ?? 'erreur')
              : String(e),
        };
      } finally {
        await page.close().catch(() => undefined);
      }
    },
    async close() {
      await browser.close();
    },
  };
}
