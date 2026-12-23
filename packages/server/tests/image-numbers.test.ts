import { expect, test } from 'vite-plus/test';
import { ImageNumbering } from '../src/image-numbers.ts';
import { fakeHarness } from './fake-harness.ts';

const image = { mediaType: 'image/png', data: 'AA==' };
const main = { key: 's', ref: 'main', cwd: '/repo' };
const agent = { key: 's/impl', ref: 'agent', cwd: '/repo' };

test('each conversation has its own numbers, and a message to all one that suits them all', () => {
  const harness = fakeHarness();
  harness.recordedImages = { main: 2, agent: 6 };
  const numbering = new ImageNumbering(harness, () => {});
  const send = (id: string, ...to: (typeof main)[]) =>
    numbering.number(to, { id, text: '[Image #1]', images: [image] }).text;
  expect(send('a', main)).toBe('[Image #3]');
  expect(send('b', agent)).toBe('[Image #7]');
  expect(send('c', main, agent)).toBe('[Image #8]');
  expect(send('d', main)).toBe('[Image #9]');
  numbering.forget(main.key, 'd');
  numbering.drop('c');
  expect([numbering.last(main), numbering.last(agent)]).toEqual([3, 7]);
  // Not yet started: it has no record.
  expect(numbering.last({ key: 's/new', ref: null, cwd: null })).toBe(0);
});
