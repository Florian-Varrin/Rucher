import { describe, expect, test } from 'vite-plus/test';
import { failureOf } from '../src/failure.ts';
import { modelInfos, selectModel } from '../src/models.ts';
import { describeTool } from '../src/tool-line.ts';
import { catalogue } from './catalogue.ts';

const params = (model: string, effort?: string) =>
  selectModel(catalogue, model, effort).model.params?.map((param) => param.value);

describe('the variant sent', () => {
  test('with no effort chosen keeps the default one, without Fast nor the long context', () => {
    expect(params('grok-4.7')).toEqual(['256k', 'high', 'false']);
    expect(params('composer')).toEqual(['false']);
    expect(selectModel(catalogue, undefined, undefined).model.id).toBe('default');
  });

  test('reads extra-high as xhigh', () => {
    expect(selectModel(catalogue, 'deep', 'xhigh')).toMatchObject({ effort: 'xhigh' });
  });

  test('is refused when it cannot be had', () => {
    expect(() => params('nope')).toThrow(/no model "nope"/);
    expect(() => params('composer', 'high')).toThrow(/does not offer/);
    expect(() => params('quick')).toThrow(/only runs as Fast/);
  });

  test('lists what can be run', () => {
    const infos = modelInfos(catalogue);
    expect(infos.map((info) => [info.id, info.efforts])).toEqual([
      ['default', []],
      ['grok-4.7', ['low', 'high']],
      ['composer-2.5', []],
      ['deep', ['xhigh']],
    ]);
  });
});

describe('tool lines', () => {
  test('translate the common tools and name the others', () => {
    expect(describeTool('grep', { pattern: 'x' })).toMatchObject({
      line: 'searches `x`',
      category: 'search',
    });
    expect(describeTool('write', { path: '/a/b.ts' }).act.text).toBe('wrote b.ts');
    expect(describeTool('computerUse', {})).toMatchObject({
      line: 'uses computerUse',
      category: 'other',
    });
    expect(describeTool('mcp', { providerIdentifier: 'other', toolName: 't' }).args).toBe('t');
  });
});

describe('an SDK error', () => {
  test('never carries the email or a key', () => {
    const { message } = failureOf(
      new Error('for a.b@example.co with crsr_0123456789abcdef and grok_0123456789abcdef'),
    );
    expect(message).toBe('for <email> with <key> and <key>');
    expect(failureOf(new Error('model grok-code-fast-1 is not available')).message).toBe(
      'model grok-code-fast-1 is not available',
    );
  });
});
