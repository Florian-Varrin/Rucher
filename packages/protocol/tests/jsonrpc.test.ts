import { expect, test } from 'vite-plus/test';
import { ERROR_CODES, parseLine, type ProtocolError } from '../src/index.ts';

function codeOf(line: string): number | undefined {
  try {
    parseLine(line);
  } catch (error) {
    return (error as ProtocolError).code;
  }
  return undefined;
}

test('requests, notifications and responses are told apart', () => {
  expect(parseLine('{"jsonrpc":"2.0","id":1,"method":"server.status"}').kind).toBe('request');
  expect(parseLine('{"jsonrpc":"2.0","method":"usage","params":{}}').kind).toBe('notification');
  expect(parseLine('{"jsonrpc":"2.0","id":"a","result":null}')).toEqual({
    kind: 'response',
    message: { jsonrpc: '2.0', id: 'a', result: null },
  });
  expect(parseLine('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"x"}}')).toEqual({
    kind: 'response',
    message: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'x' } },
  });
});

test('invalid input maps to the JSON-RPC error codes', () => {
  expect(codeOf('{not json')).toBe(ERROR_CODES.PARSE_ERROR);
  expect(codeOf('[1]')).toBe(ERROR_CODES.INVALID_REQUEST);
  expect(codeOf('{"jsonrpc":"1.0","id":1,"method":"x"}')).toBe(ERROR_CODES.INVALID_REQUEST);
  expect(codeOf('{"jsonrpc":"2.0","id":1.5,"method":"x"}')).toBe(ERROR_CODES.INVALID_REQUEST);
  expect(codeOf('{"jsonrpc":"2.0","id":1}')).toBe(ERROR_CODES.INVALID_REQUEST);
});
