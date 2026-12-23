import { expect, test, vi } from 'vite-plus/test';
import {
  newDocAttachments,
  readClipboardImage,
  readNativeImages,
  splitDropped,
} from '../src/platform/native-files.ts';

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

function pasted(text: string, file: File | null = null): DataTransfer {
  const items = file ? [{ kind: 'file', type: file.type, getAsFile: () => file }] : [];
  return { items, getData: () => text } as unknown as DataTransfer;
}

test('a paste with neither a file nor text asks the shell for the clipboard image', async () => {
  const image = { mediaType: 'image/png' as const, data: 'AQID', bytes: 3 };
  const clipboardImage = vi.fn(() => Promise.resolve(image));
  expect(await readClipboardImage({ clipboardImage }, pasted(''))).toEqual({ image, notice: null });

  clipboardImage.mockClear();
  const none = { image: null, notice: null };
  const file = new File(['x'], 'a.png', { type: 'image/png' });
  expect(await readClipboardImage({ clipboardImage }, pasted('hello'))).toEqual(none);
  expect(await readClipboardImage({ clipboardImage }, pasted('', file))).toEqual(none);
  expect(clipboardImage).not.toHaveBeenCalled();
  expect(await readClipboardImage({}, pasted(''))).toEqual(none);
});

test('an empty clipboard stays silent and a shell error is a notice', async () => {
  const empty = await readClipboardImage({ clipboardImage: () => Promise.resolve(null) }, null);
  expect(empty).toEqual({ image: null, notice: null });
  // Tauri rejects with the command's error string.
  const clipboardImage = vi.fn().mockRejectedValue('Pasting an image needs wl-paste');
  expect(await readClipboardImage({ clipboardImage }, pasted(''))).toEqual({
    image: null,
    notice: 'Pasting an image needs wl-paste',
  });
});
