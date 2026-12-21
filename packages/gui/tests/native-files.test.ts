import { expect, test } from 'vite-plus/test';
import { newDocAttachments, readNativeImages, splitDropped } from '../src/platform/native-files.ts';

test('dropped paths split into images and documents', () => {
  expect(splitDropped(['/a/x.PNG', '/a/y.md', '/a/z.jpeg', '/a/w.txt'])).toEqual({
    images: ['/a/x.PNG', '/a/z.jpeg'],
    documents: ['/a/y.md', '/a/w.txt'],
  });
});

test('images are read by the shell and stop at the composer limits', async () => {
  const read = (path: string) =>
    Promise.resolve({ mediaType: 'image/png' as const, data: path, bytes: 10 });
  const result = await readNativeImages({ readImage: read }, ['/a.png', '/b.png'], []);
  expect(result.images.map((image) => image.data)).toEqual(['/a.png', '/b.png']);
  expect(result.notice).toBeNull();

  const full = Array.from({ length: 20 }, () => ({ bytes: 1 }));
  const refused = await readNativeImages({ readImage: read }, ['/a.png'], full);
  expect(refused.images).toEqual([]);
  expect(refused.notice).toContain('At most');
});

test('a read error is a notice and keeps the images already read', async () => {
  const read = (path: string) =>
    path === '/bad.png'
      ? Promise.reject(new Error('This file was not dropped or picked'))
      : Promise.resolve({ mediaType: 'image/png' as const, data: path, bytes: 1 });
  const result = await readNativeImages({ readImage: read }, ['/a.png', '/bad.png'], []);
  expect(result.images).toHaveLength(1);
  expect(result.notice).toBe('This file was not dropped or picked');
});

test('a drop on a proposal attaches only the documents it does not carry', () => {
  expect(
    newDocAttachments(['/a.md', '/b.png', '/a.md', '/c.md'], [{ type: 'doc', path: '/c.md' }]),
  ).toEqual([{ type: 'doc', path: '/a.md' }]);
});
