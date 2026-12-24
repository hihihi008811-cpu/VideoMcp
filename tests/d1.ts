// A small D1 stand-in over Node's built-in SQLite, so tests run the real SQL and
// real migrations without a Cloudflare account.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

export function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(MIGRATIONS).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }

  function statement(sql: string, params: any[] = []) {
    const execute = () => sqlite.prepare(sql).all(...params).map((row) => ({ ...row }));
    return {
      execute,
      bind: (...next: any[]) => statement(sql, next),
      first: async () => execute()[0] ?? null,
      all: async () => ({ results: execute(), success: true }),
      run: async () => {
        execute();
        return { success: true };
      },
    };
  }

  const d1 = {
    prepare: (sql: string) => statement(sql),
    // One transaction with no await inside, so parallel batches cannot interleave.
    async batch(statements: ReturnType<typeof statement>[]) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((item) => ({ results: item.execute(), success: true }));
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };

  return { sqlite, d1: d1 as any };
}
