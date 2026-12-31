import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, expect, test } from 'vite-plus/test';
import { MEMORY_DB, openDatabase, reuseStatements, transaction } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'rucher-statements-'));
process.env.CARNET_TEST_ROOT = root;
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('the same SQL text is prepared once per connection', () => {
  const db = openDatabase(MEMORY_DB);
  const other = openDatabase(MEMORY_DB);
  const statement = db.prepare('SELECT ? AS value');
  expect(db.prepare('SELECT ? AS value')).toBe(statement);
  expect(other.prepare('SELECT ? AS value')).not.toBe(statement);
  expect(statement.get(1)).toEqual({ value: 1 });
  expect(statement.get()).toEqual({ value: null });
  db.close();
  other.close();
});

test('a reused statement sees later writes and schema changes', () => {
  const path = join(root, 'carnet.db');
  const reader = openDatabase(path);
  const writer = openDatabase(path);
  writer.exec('CREATE TABLE probe (a INTEGER); INSERT INTO probe VALUES (1), (2)');
  const first = () => reader.prepare('SELECT * FROM probe ORDER BY a').get();
  expect(first()).toEqual({ a: 1 });
  writer.exec('DELETE FROM probe WHERE a = 1');
  expect(first()).toEqual({ a: 2 });
  writer.exec('ALTER TABLE probe ADD COLUMN b INTEGER');
  expect(first()).toEqual({ a: 2, b: null });
  reader.close();
  writer.close();
});

test('past the limit the least recently used text is dropped, and stays usable by its holder', () => {
  const db = reuseStatements(new DatabaseSync(MEMORY_DB), 2);
  const one = db.prepare('SELECT 1 AS value');
  const two = db.prepare('SELECT 2 AS value');
  expect(db.prepare('SELECT 1 AS value')).toBe(one);
  db.prepare('SELECT 3 AS value');
  expect(db.prepare('SELECT 1 AS value')).toBe(one);
  expect(db.prepare('SELECT 2 AS value')).not.toBe(two);
  expect(two.get()).toEqual({ value: 2 });
  db.close();
});

test.each(['outside a transaction', 'in a rolled back transaction'])(
  'a statement which threw runs right the next time, %s',
  (where) => {
    const db = openDatabase(MEMORY_DB);
    db.exec('CREATE TABLE probe (a INTEGER NOT NULL UNIQUE)');
    const insert = () => db.prepare('INSERT INTO probe VALUES (?)');
    const all = () => db.prepare('SELECT a FROM probe ORDER BY a').all();
    insert().run(1);
    const failures = () => {
      expect(() => insert().run(1)).toThrow('UNIQUE constraint failed');
      insert().run(2);
      expect(() => insert().run(null)).toThrow('NOT NULL constraint failed');
      expect(() => insert().run(3, 4)).toThrow('column index out of range');
      expect(() => insert().run(Symbol('bad') as never)).toThrow('cannot be bound');
      insert().run(3);
      expect(all()).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
    };
    if (where === 'outside a transaction') failures();
    else {
      expect(() =>
        transaction(db, () => {
          failures();
          throw new Error('undo');
        }),
      ).toThrow('undo');
      expect(all()).toEqual([{ a: 1 }]);
      insert().run(2);
      expect(all()).toEqual([{ a: 1 }, { a: 2 }]);
    }
    db.close();
  },
);

test('after close, a kept and a new text fail at prepare', () => {
  const db = openDatabase(MEMORY_DB);
  db.prepare('SELECT 1');
  db.prepare('SELECT * FROM sqlite_schema');
  db.close();
  expect(() => db.prepare('SELECT 1')).toThrow('database is not open');
  expect(() => db.prepare('SELECT * FROM sqlite_schema')).toThrow('database is not open');
  expect(() => db.prepare('SELECT 2')).toThrow('database is not open');
});

// A kept statement is shared: an open iterator or a changed setting would reach its other users.
test('no source iterates a statement or changes its settings', () => {
  const packages = join(import.meta.dirname, '../..');
  const sources = globSync('*/src/**/*.ts', { cwd: packages });
  expect(sources).toContain(join('carnet', 'src', 'db', 'open.ts'));
  const shared =
    /\.(iterate|setReadBigInts|setReturnArrays|setAllow(Bare|Unknown)NamedParameters)\b/;
  expect(sources.filter((path) => shared.test(readFileSync(join(packages, path), 'utf8')))).toEqual(
    [],
  );
});

test('kept `*` texts stay right after another connection drops and adds a column', () => {
  const path = join(root, 'columns.db');
  const reader = openDatabase(path);
  const writer = openDatabase(path);
  writer.exec('CREATE TABLE probe (a INTEGER, b INTEGER); INSERT INTO probe VALUES (1, 2)');
  const texts = ['SELECT * FROM probe', 'SELECT probe.* FROM probe WHERE a = 1'];
  const read = () => texts.map((sql) => reader.prepare(sql).all());
  expect(read()).toEqual([[{ a: 1, b: 2 }], [{ a: 1, b: 2 }]]);
  const kept = reader.prepare(texts[0]!);
  expect(reader.prepare(texts[0]!)).toBe(kept);
  writer.exec('ALTER TABLE probe DROP COLUMN b');
  expect(read()).toEqual([[{ a: 1 }], [{ a: 1 }]]);
  writer.exec('ALTER TABLE probe ADD COLUMN c INTEGER');
  expect(read()).toEqual([[{ a: 1, c: null }], [{ a: 1, c: null }]]);
  reader.close();
  writer.close();
});

test('the first `*` text of a connection sees a column dropped since it opened', () => {
  const path = join(root, 'first.db');
  const writer = openDatabase(path);
  writer.exec('CREATE TABLE probe (a INTEGER, b INTEGER); INSERT INTO probe VALUES (1, 2)');
  const reader = openDatabase(path);
  reader.prepare('SELECT a, b FROM probe').all();
  writer.exec('ALTER TABLE probe DROP COLUMN b');
  expect(reader.prepare('SELECT * FROM probe').all()).toEqual([{ a: 1 }]);
  reader.close();
  writer.close();
});
