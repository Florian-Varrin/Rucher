import {
  imageMark,
  imageMarks,
  imageRange,
  renumberImages,
  replaceImageMarks,
} from '@rucher/protocol';

interface Image {
  id: string;
}

// A text whose image marks are numbered from `first`, 1 when absent.
export interface Written<T extends Image> {
  text: string;
  images: T[];
  first?: number;
}

export const numbersOf = (images: readonly { number?: number | undefined }[]): number[] =>
  images.map((image, at) => image.number ?? at + 1);

// The text numbered from `to` instead of `from`.
export function moved(text: string, images: number, from: number, to: number): string {
  const numbered = imageRange(images, from).map((number) => ({ number }));
  return renumberImages(text, numbered, to).text;
}

// Each image without a mark gets one at the end.
export function placeMarks(text: string, images: number, first = 1): string {
  const placed = imageMarks(text, imageRange(images, first)).length;
  if (placed === images) return text;
  const missing = imageRange(images - placed, first + placed).map(imageMark);
  return `${text}${text === '' || /\s$/.test(text) ? '' : ' '}${missing.join(' ')}`;
}

export function stripMarks(text: string, images: number, first = 1): string {
  return replaceImageMarks(text, imageRange(images, first), () => '').trim();
}

// Marks whose images are elsewhere: some may have been deleted, or moved out of order.
export function stripUnheld(text: string, images: number, first = 1): string {
  return text
    .replace(/\[Image #(\d+)\]/g, (mark, digits: string) => {
      const at = Number(digits) - first;
      return at >= 0 && at < images ? '' : mark;
    })
    .trim();
}

export function withoutImages<T extends Image>(
  text: string,
  images: readonly T[],
  ids: readonly string[],
  first = 1,
): Written<T> {
  const kept = images.filter((image) => !ids.includes(image.id));
  const renumbered = replaceImageMarks(text, imageRange(images.length, first), (index) => {
    const at = kept.indexOf(images[index]!);
    return at >= 0 ? imageMark(first + at) : '';
  });
  return { text: placeMarks(renumbered, kept.length, first), images: kept };
}

// A text edited outside the field: its marks may have moved or gone, their images follow.
export function remarked<T extends Image>(
  text: string,
  images: readonly T[],
  first = 1,
): Written<T> {
  const kept: T[] = [];
  const seen = new Set<number>();
  const renumbered = text.replace(/\[Image #(\d+)\]/g, (mark, digits: string) => {
    const number = Number(digits);
    const image = images[number - first];
    if (!image || seen.has(number)) return mark;
    seen.add(number);
    return imageMark(first + kept.push(image) - 1);
  });
  return { text: renumbered, images: kept };
}
