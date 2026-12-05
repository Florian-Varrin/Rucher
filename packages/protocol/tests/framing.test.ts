import { expect, test } from 'vite-plus/test';
import { createLineDecoder, encodeLine, ERROR_CODES, type ProtocolError } from '../src/index.ts';

test('a message survives being split into single bytes', () => {
  const message = { jsonrpc: '2.0', method: 'chat.delta', params: { text: 'ligne\navec é 🐝' } };
  const bytes = new TextEncoder().encode(encodeLine(message));
  const decoder = createLineDecoder();
  const lines = [...bytes].flatMap((byte) => decoder.push(Uint8Array.of(byte)));
  expect(lines.map((line) => JSON.parse(line))).toEqual([message]);
});

test('several messages in one chunk, a partial tail and blank lines', () => {
  const decoder = createLineDecoder();
  expect(decoder.push('{"a":1}\n\n{"b":2}\r\n{"c"')).toEqual(['{"a":1}', '{"b":2}']);
  expect(decoder.push(':3}\n')).toEqual(['{"c":3}']);
  expect(decoder.push('{"d":4}')).toEqual([]);
  expect(decoder.end()).toEqual(['{"d":4}']);
});

test('a line over the limit is refused', () => {
  const decoder = createLineDecoder(8);
  expect(decoder.push('12345678\n')).toEqual(['12345678']);
  let error: ProtocolError | undefined;
  try {
    decoder.push('123456789');
  } catch (caught) {
    error = caught as ProtocolError;
  }
  expect(error?.code).toBe(ERROR_CODES.PARSE_ERROR);
});

test('a terminated line over the limit is refused', () => {
  const decoder = createLineDecoder(8);
  let error: ProtocolError | undefined;
  try {
    decoder.push('123456789\nnext\n');
  } catch (caught) {
    error = caught as ProtocolError;
  }
  expect(error?.code).toBe(ERROR_CODES.PARSE_ERROR);
  expect(decoder.push('ok\n')).toEqual(['ok']);
});
