import type { AttachmentInput } from '@rucher/protocol';
import { clipboardImages, imageProblem, type PendingImage } from '../chat/images.ts';
import type { Platform } from './platform.ts';

const IMAGE_PATH = /\.(png|jpe?g|gif|webp)$/i;

export function splitDropped(paths: readonly string[]): { images: string[]; documents: string[] } {
  return {
    images: paths.filter((path) => IMAGE_PATH.test(path)),
    documents: paths.filter((path) => !IMAGE_PATH.test(path)),
  };
}

// The images the shell reads for dropped or picked paths, within what the composer already holds.
export async function readNativeImages(
  platform: Pick<Platform, 'readImage'>,
  paths: readonly string[],
  held: readonly { bytes: number }[],
): Promise<{ images: Omit<PendingImage, 'id'>[]; notice: string | null }> {
  const images: Omit<PendingImage, 'id'>[] = [];
  if (!platform.readImage) return { images, notice: null };
  for (const path of paths) {
    try {
      const image = await platform.readImage(path);
      const problem = imageProblem([...held, ...images], {
        type: image.mediaType,
        size: image.bytes,
      });
      if (problem) return { images, notice: problem };
      images.push(image);
    } catch (error) {
      return { images, notice: String((error as Error)?.message ?? error) };
    }
  }
  return { images, notice: null };
}

// The shell's clipboard image, for a paste that shows the page neither a file nor text.
export async function readClipboardImage(
  platform: Pick<Platform, 'clipboardImage'>,
  pasted: DataTransfer | null,
): Promise<{ image: Omit<PendingImage, 'id'> | null; notice: string | null }> {
  const visible = clipboardImages(pasted).length > 0 || !!pasted?.getData('text/plain');
  if (visible || !platform.clipboardImage) return { image: null, notice: null };
  try {
    return { image: await platform.clipboardImage(), notice: null };
  } catch (error) {
    return { image: null, notice: String((error as Error)?.message ?? error) };
  }
}

// The dropped documents a proposal does not carry yet.
export function newDocAttachments(
  paths: readonly string[],
  attached: readonly AttachmentInput[],
): AttachmentInput[] {
  const held = new Set(attached.flatMap((item) => (item.type === 'doc' ? [item.path] : [])));
  return [...new Set(splitDropped(paths).documents)]
    .filter((path) => !held.has(path))
    .map((path) => ({ type: 'doc', path }));
}

// Where the paths of a native drop go: an open proposal takes the documents, else the session does.
export function routeDrop(
  paths: readonly string[],
  proposalOpen: boolean,
): { images: string[]; proposal: string[]; references: string[] } {
  const { images, documents } = splitDropped(paths);
  return {
    images,
    proposal: proposalOpen ? documents : [],
    references: proposalOpen ? [] : documents,
  };
}
