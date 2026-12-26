import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { MEMORY_DB, openDatabase } from '@rucher/carnet';
import { databasePath } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { tempDirectory, testHome } from './helpers.ts';
import { memoryDatabase, seedDatabase } from './migrated-database.ts';

function described(db: DatabaseSync) {
  const all = (sql: string) => db.prepare(sql).all();
  const schema = all('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name');
  const tables = schema.filter((row) => row.type === 'table').map((row) => String(row.name));
  const pragmas = ['user_version', 'foreign_keys', 'busy_timeout', 'journal_mode', 'page_size'];
  const described = {
    schema,
    rows: tables.map((table) => [table, all(`SELECT * FROM "${table}"`)]),
    pragmas: pragmas.map((pragma) => all(`PRAGMA ${pragma}`)),
  };
  db.close();
  return described;
}

test('a copied database is the same as a new one, in a file and in memory', () => {
  const env = testHome();
  seedDatabase(env);
  const file = openDatabase(join(tempDirectory(), 'carnet.db'));

  expect(described(openDatabase(databasePath(env)))).toEqual(described(file));
  expect(described(memoryDatabase())).toEqual(described(openDatabase(MEMORY_DB)));
});
