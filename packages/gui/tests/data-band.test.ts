import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import DataBand from '../src/shell/DataBand.vue';

const render = (notice?: string) => renderToString(createSSRApp(DataBand, { notice }));

test('the band shows the notice of a folder that is not the real one, and nothing else', async () => {
  expect(await render('Test data · ~/shop-try · copied on 23 Dec')).toContain(
    'Test data · ~/shop-try · copied on 23 Dec',
  );
  expect(await render()).not.toContain('data-band');
});
