import { describe, expect, it } from 'vitest';

import { isChallenge, worthRendering } from '../src/browser.ts';
import type { RegistryText } from '../src/check.ts';
import type { Reference } from '../src/ingest.ts';
import { toCatchUp } from '../src/main.ts';

const t = (id: string): RegistryText => ({
  id,
  flag: 'EE',
  title: id,
  url: `https://example.ee/${id}`,
  alternates: [],
});

describe('rattrapage du lundi (Mac)', () => {
  it('les textes pas lus avec succès depuis 5 jours, ou jamais lus', () => {
    const now = new Date('2026-12-21T08:00:00Z');
    const refs = new Map<string, Reference>([
      ['lu', { id: 'lu', ref_hash: 'a', state: 'ok', checked_at: '2026-12-21T02:30:00Z' }],
      ['vieux', { id: 'vieux', ref_hash: 'a', state: 'ok', checked_at: '2026-12-14T08:05:00Z' }],
      ['sans-date', { id: 'sans-date', ref_hash: 'a', state: 'ok' }],
      ['bloque', { id: 'bloque', ref_hash: null, state: 'non_surveille', checked_at: '2026-12-21T02:30:00Z' }],
      ['neuf', { id: 'neuf', ref_hash: null, state: 'nouveau' }],
      ['change', { id: 'change', ref_hash: 'b', state: 'changement', checked_at: '2026-12-20T02:30:00Z' }],
      ['mort', { id: 'mort', ref_hash: null, state: 'lien_mort', checked_at: '2026-12-21T02:30:00Z' }],
    ]);
    const ids = toCatchUp(
      ['lu', 'vieux', 'sans-date', 'bloque', 'neuf', 'change', 'mort', 'inconnu'].map(t),
      refs,
      now,
    ).map((x) => x.id);
    expect(ids).toEqual(['vieux', 'sans-date', 'bloque', 'neuf', 'mort', 'inconnu']);
  });

  it('Chrome seulement pour une page vide ou en JavaScript, jamais pour un refus', () => {
    expect(
      worthRendering({
        kind: 'unreadable',
        status: 200,
        reason: 'page presque vide (JavaScript ?)',
      }),
    ).toBe(true);
    expect(
      worthRendering({
        kind: 'unreadable',
        status: 403,
        reason: 'le site refuse les robots (HTTP 403)',
      }),
    ).toBe(false);
    expect(
      worthRendering({
        kind: 'unreadable',
        status: null,
        reason: 'interdit par robots.txt',
      }),
    ).toBe(false);
    expect(
      worthRendering({ kind: 'dead', status: 404, reason: 'HTTP 404' }),
    ).toBe(false);
  });

  it('page de défi anti-robot : non contournée ; script de détection sur une vraie page : lue', () => {
    expect(
      isChallenge(
        '<html><head><title>Just a moment...</title></head><body><div id="cf-chl-widget"></div></body></html>',
      ),
    ).toBe(true);
    const law = Array.from(
      { length: 80 },
      (_, i) =>
        `<p>§ ${i}. Väikelaeval peab olema päästevest igale inimesele.</p>`,
    ).join('');
    expect(
      isChallenge(
        `<html><body><main>${law}</main><form>captcha</form></body></html>`,
      ),
    ).toBe(false);
  });
});
