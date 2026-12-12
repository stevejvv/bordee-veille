// Extraction du texte d'une page (HTML : contenu principal seulement) ou d'un
// PDF, puis normalisation : ce qui est comparé d'une semaine à l'autre.

import { parse, type HTMLElement } from 'node-html-parser';
import { extractText, getDocumentProxy } from 'unpdf';

/** Taille maximale d'un texte gardé en base (colonne ref_text). */
export const MAX_TEXT = 2_000_000;
/** En dessous, la page n'a pas de vrai contenu lisible (site en JavaScript…). */
export const MIN_TEXT = 300;

const NOISE = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'object',
  'nav',
  'header',
  'footer',
  'aside',
  'form',
  'button',
  'select',
  'dialog',
  '[role=navigation]',
  '[role=banner]',
  '[role=contentinfo]',
  '[aria-hidden=true]',
  '.breadcrumb',
  '.breadcrumbs',
  '.cookie',
  '.cookies',
  '#cookie-banner',
  '.skip-link',
];
const MAIN = [
  'main',
  '[role=main]',
  'article',
  '#content',
  '#main',
  '.content',
  '#main-content',
];

/** Lignes de date de mise à jour, d'impression ou de visite : elles bougent sans que le texte change. */
const VOLATILE = [
  /^(page\s+)?(last\s+)?(updated|modified|reviewed|printed|generated)\b.{0,40}\d/i,
  /^(dernière\s+)?(mise\s+à\s+jour|modifi[ée]e?\s+le|imprimé\s+le|consulté\s+le|page\s+générée)\b/i,
  /^(stand|zuletzt\s+(aktualisiert|geändert)|letzte\s+änderung|abgerufen\s+am)\b.{0,40}\d/i,
  /^(última\s+(actualización|modificación|atualização)|actualizado\s+el|atualizado\s+em)\b/i,
  /^(ultimo\s+aggiornamento|aggiornato\s+al)\b/i,
  /^(laatst\s+(bijgewerkt|gewijzigd)|bijgewerkt\s+op)\b/i,
  /^(senast\s+(uppdaterad|ändrad)|sist\s+(oppdatert|endret)|sidst\s+opdateret)\b/i,
  /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(\s+\d{1,2}:\d{2}(:\d{2})?)?$/,
  /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?$/,
  /^(visitors?|visites?|besucher|vues?)\s*[:：]?\s*\d[\d\s.,]*$/i,
];

function cutLongLine(line: string): string[] {
  if (line.length <= 400) return [line];
  // Une ligne par phrase : un diff lisible pour les PDF et les pages en un bloc.
  return line.split(/(?<=[.;:!?。；])\s+(?=\S)/u).filter((s) => s.length > 0);
}

/** Texte brut → lignes comparables (espaces, Unicode, dates de page). */
export function normalize(text: string): string {
  const lines: string[] = [];
  for (const raw of text.normalize('NFC').split(/\r?\n/)) {
    const line = raw
      .replace(/\u00ad/g, '')
      // Caractères de contrôle (un PDF peut rendre des NUL, que Postgres
      // refuse) et demi-caractères isolés : jamais du texte.
      .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]|\p{Cs}/gu, '')
      .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff\t]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (line === '' || VOLATILE.some((re) => re.test(line))) continue;
    lines.push(...cutLongLine(line));
  }
  const out = lines.join('\n');
  return out.length <= MAX_TEXT
    ? out
    : out.slice(0, out.lastIndexOf('\n', MAX_TEXT));
}

/** HTML → texte du contenu principal (sans menus, bandeaux, scripts). */
export function htmlText(
  html: string,
  opts: { keepForms?: boolean } = {},
): string {
  const root = parse(html, {
    comment: false,
    blockTextElements: { pre: true },
  });
  for (const sel of NOISE) {
    if (opts.keepForms && sel === 'form') continue;
    for (const el of root.querySelectorAll(sel)) el.remove();
  }
  const body: HTMLElement = root.querySelector('body') ?? root;
  const bodyLen = body.structuredText.length;
  for (const sel of MAIN) {
    const candidates = root.querySelectorAll(sel);
    // Le plus long des candidats, s'il porte l'essentiel de la page.
    const best = candidates.sort(
      (a, b) => b.structuredText.length - a.structuredText.length,
    )[0];
    if (best && best.structuredText.length >= Math.max(MIN_TEXT, bodyLen * 0.3))
      return best.structuredText;
  }
  return body.structuredText;
}

/** PDF → texte, page par page. Un PDF scanné (images seules) rend un texte vide. */
export async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: false });
  return text.join('\n');
}

/** Jeu de caractères d'une page : en-tête HTTP, sinon <meta>, sinon UTF-8. */
export function decodeHtml(
  bytes: Uint8Array,
  contentType: string | null,
): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1];
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  for (const label of [fromHeader, fromMeta, 'utf-8']) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // Jeu de caractères inconnu de Node : on essaie le suivant.
      continue;
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export type Kind = 'pdf' | 'html' | 'text' | 'other';

export function kindOf(
  contentType: string | null,
  bytes: Uint8Array,
  url: string,
): Kind {
  const ct = (contentType ?? '').toLowerCase();
  const magic = new TextDecoder('latin1').decode(bytes.subarray(0, 5));
  if (magic === '%PDF-' || ct.includes('application/pdf')) return 'pdf';
  if (ct.includes('html') || ct.includes('xml')) return 'html';
  if (ct.startsWith('text/plain')) return 'text';
  if (ct === '' && /\.pdf($|\?)/i.test(url)) return 'pdf';
  if (ct === '' || ct.includes('octet-stream'))
    return /^\s*</.test(
      new TextDecoder('latin1').decode(bytes.subarray(0, 200)),
    )
      ? 'html'
      : 'other';
  return 'other';
}

/** Page de blocage anti-robot ou page vide qui demande JavaScript. */
export function looksBlocked(text: string): boolean {
  if (text.length >= 3000) return false;
  return /javascript|captcha|just a moment|checking your browser|enable javascript|activer javascript|javascript (is )?(required|disabled)|access denied|request rejected|accès refusé|attention required|bot detection|cf-chl|incapsula|are you a robot|vous n'êtes pas un robot/i.test(
    text,
  );
}
