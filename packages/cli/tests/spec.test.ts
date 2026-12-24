import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpecIndex } from '@rucher/config';
import { SPEC_INDEX_FILE, SPEC_SKILL } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import {
  specDiff,
  specImport,
  specIndex,
  specRegen,
  specRemove,
  specSkill,
  type WithCarnet,
} from '../src/commands/spec.ts';
import { makeCarnet, makeIo, SESSION, tempDirectory } from './helpers.ts';

const INDEX = `version: 1
revision: 1
entries:
  - path: overview.md
    description: "The \\"shop\\" at a glance"
    type: global
    sections:
      - { title: "9.2", description: "Cart or order" }
`;

function setup() {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const folder = join(root, 'specs');
  mkdirSync(folder);
  writeFileSync(join(folder, 'overview.md'), '# Shop\n\n## 9.2 Cart\n\nText.\n');
  const withCarnet: WithCarnet = (run) => run(carnet);
  const io = makeIo({ cwd: root });
  const text = () => {
    const written = io.output.join('');
    io.output.length = 0;
    return written;
  };
  return { carnet, root, folder, io, withCarnet, text };
}

const writeIndex = (folder: string, text = INDEX) =>
  writeFileSync(join(folder, SPEC_INDEX_FILE), text);

test('a folder without an index is not attached: the request to write one is printed', () => {
  const { carnet, folder, io, withCarnet, text } = setup();
  expect(specImport(io, withCarnet, 'specs')).toBe(1);
  const request = text();
  expect(request).toContain('without a worktree');
  expect(request).toContain(`Write ${folder}/${SPEC_INDEX_FILE}`);
  expect(request).toContain(`rucher spec index '${folder}'`);
  expect(carnet.specs.folders(SESSION)).toEqual([]);
});

test('rucher spec attaches, shows a changed entry since a revision, and detaches', () => {
  const { carnet, folder, io, withCarnet, text } = setup();
  writeIndex(folder);
  expect(specImport(io, withCarnet, 'specs')).toBe(0);
  expect(text()).toBe(`attached to the session: ${folder}: 1 entry, revision 1\n`);
  expect(specDiff(carnet, io)).toBe(0);
  expect(text()).toContain('no change since revision 1');

  writeFileSync(join(folder, 'overview.md'), '# Shop\n\n## 9.2 Cart\n\nOther text.\n');
  writeIndex(folder, INDEX.replace('revision: 1', 'revision: 2'));
  const changed = [
    'since revision 1 → 2',
    'modified  overview  overview.md  description may be stale',
    'modified  overview#9.2',
  ];
  expect(specDiff(carnet, io, { since: '1' })).toBe(0);
  let output = text();
  for (const line of changed) expect(output).toContain(line);
  expect(specDiff(carnet, io)).toBe(0);
  output = text();
  for (const line of changed) expect(output).toContain(line);
  // The day of the import, then a day before it: both mean the first state seen.
  for (const since of ['2026-10-31', '2026-01-01']) {
    expect(specDiff(carnet, io, { since })).toBe(0);
    output = text();
    for (const line of changed) expect(output).toContain(line);
  }
  expect(specDiff(carnet, io, { since: '2999-01-01' })).toBe(0);
  expect(text()).toContain('no change since revision 2');
  expect(specDiff(carnet, io, { since: '7' })).toBe(1);
  expect(text()).toContain('Never read at revision 7');

  specRemove(carnet, io, 'specs');
  expect(carnet.specs.folders(SESSION)).toEqual([]);
});

test('rucher spec index names the entry and the line of each problem', () => {
  const { folder, io, withCarnet, text } = setup();
  writeIndex(folder);
  expect(specIndex(io, withCarnet, folder)).toBe(0);
  expect(text()).toBe(`${folder}: 1 entry, revision 1\n`);

  writeFileSync(join(folder, 'extra.md'), '# Extra\n');
  writeFileSync(join(folder, 'overview.md'), '# Shop\n');
  expect(specIndex(io, withCarnet, folder)).toBe(1);
  const output = text();
  expect(output).toContain('error: line 8: entry 1 (overview.md): no heading starts with "9.2"');
  expect(output).toContain('warning: extra.md: not in the index');

  writeIndex(folder, INDEX.replace('"The \\"shop\\" at a glance"', 'The shop'));
  expect(() => specIndex(io, withCarnet, folder)).toThrow(
    /line 5: entry 1 \(overview.md\): description: must be quoted/,
  );
});

test('rucher spec regen asks for the entries named, else those that need it', () => {
  const { folder, io, withCarnet, text } = setup();
  writeIndex(folder);
  specImport(io, withCarnet, 'specs');
  text();
  expect(specRegen(io, withCarnet, [])).toBe(0);
  expect(text()).toContain('nothing to redo');
  specRegen(io, withCarnet, ['overview']);
  expect(text()).toContain('rewrite their descriptions and sections: overview.');
  writeFileSync(join(folder, 'extra.md'), '# Extra\n');
  specRegen(io, withCarnet, [], { folder: 'specs' });
  expect(text()).toContain('extra.md: not in the index');
  expect(() => specRegen(io, withCarnet, ['none'])).toThrow('No spec entry none: overview');
});

test('a removed file is said missing, not badly described', () => {
  const { carnet, folder, io, withCarnet, text } = setup();
  writeIndex(folder);
  specImport(io, withCarnet, 'specs');
  rmSync(join(folder, 'overview.md'));
  text();
  specDiff(carnet, io);
  const output = text();
  expect(output).toContain('modified  overview  overview.md  file missing');
  expect(output).not.toContain('stale');
  expect(output).not.toContain('overview#9.2');
});

test('rucher spec regen picks the entries whose file changed since they were described', () => {
  const { carnet, folder, io, withCarnet, text } = setup();
  writeIndex(folder);
  specImport(io, withCarnet, 'specs');
  writeFileSync(join(folder, 'overview.md'), '# Shop\n\n## 9.2 Cart\n\nOther text.\n');
  specDiff(carnet, io);
  text();
  specRegen(io, withCarnet, [], { folder: 'specs' });
  expect(text()).toContain('rewrite their descriptions and sections: overview.');
  writeIndex(folder, INDEX.replace('at a glance', 'in short'));
  specRegen(io, withCarnet, []);
  expect(text()).toContain('nothing to redo');
});

test('the exported skill makes a valid index and names the format version', () => {
  const directory = tempDirectory();
  specSkill(makeIo(), directory);
  const written = readFileSync(join(directory, 'rucher-spec', 'SKILL.md'), 'utf8');
  expect(written).toBe(SPEC_SKILL);
  expect(written).toMatch(/^---\nname: rucher-spec\ndescription: /);
  expect(written).toContain('Index format: **version 1**');
  const example = /```yaml\n([\s\S]*?)```/.exec(written)![1]!;
  const { entries } = parseSpecIndex(example, 'skill');
  expect(entries).toHaveLength(3);
  expect(entries[1]!.description).toBe("The shop's framing: concepts, architecture");
  // Both ways of quoting an apostrophe the skill gives.
  for (const quoted of [`"The shop's cart"`, `'The shop''s cart'`]) {
    expect(written).toContain(quoted);
    const index = `version: 1\nentries:\n  - { path: a.md, type: t, description: ${quoted} }\n`;
    expect(parseSpecIndex(index, 'skill').entries[0]!.description).toBe("The shop's cart");
  }
});
