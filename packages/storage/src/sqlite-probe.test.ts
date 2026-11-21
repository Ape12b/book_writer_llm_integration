import { describe, expect, it } from 'vitest';
import { probeSqlite } from './sqlite-probe';

describe('sqlite spike', () => {
  it('supports foreign keys and transaction rollback', () => {
    const r = probeSqlite();
    expect(r.foreignKeys).toBe(true);
    expect(r.transactionRolledBack).toBe(true);
  });
});