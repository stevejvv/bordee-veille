import { describe, expect, it } from 'vitest';

import { closeQuietly, errorOutcome } from '../src/main.ts';

describe('un passage qui se termine toujours', () => {
  it('une connexion coupée devient une erreur passagère du texte', () => {
    expect(errorOutcome(new TypeError('terminated'))).toEqual({
      kind: 'error',
      status: null,
      reason: 'terminated',
    });
  });

  it('ferme le navigateur même s’il échoue', async () => {
    let closed = false;
    await closeQuietly({
      close: async () => {
        closed = true;
        throw new Error('déjà fermé');
      },
    });
    expect(closed).toBe(true);
    await closeQuietly(null);
  });
});
