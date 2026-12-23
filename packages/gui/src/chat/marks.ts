import { imageMark, imageMarks } from '@rucher/protocol';

interface Image {
  id: string;
}

export interface Written<T extends Image> {
  text: string;
  images: T[];
}

// Each image without a mark gets one at the end.
export function placeMarks(text: string, images: number): string {
  const placed = imageMarks(text, images).length;
  if (placed === images) return text;
  const missing = Array.from({ length: images - placed }, (_, at) => imageMark(placed + at + 1));
  return `${text}${text === '' || /\s$/.test(text) ? '' : ' '}${missing.join(' ')}`;
}

function replaceMarks(text: string, images: number, by: (index: number) => string): string {
  let out = '';
  let at = 0;
  imageMarks(text, images).forEach((mark, index) => {
    out += text.slice(at, mark.from) + by(index);
    at = mark.to;
  });
  return out + text.slice(at);
}

export function stripMarks(text: string, images: number): string {
  return replaceMarks(text, images, () => '').trim();
}

// Marks whose images are elsewhere: some may have been deleted, or moved out of order.
export function stripUnheld(text: string, images: number): string {
  return text
    .replace(/\[Image #(\d+)\]/g, (mark, digits: string) => {
      const number = Number(digits);
      return number >= 1 && number <= images ? '' : mark;
    })
    .trim();
}

export function withoutImages<T extends Image>(
  text: string,
  images: readonly T[],
  ids: readonly string[],
): Written<T> {
  const kept = images.filter((image) => !ids.includes(image.id));
  const renumbered = replaceMarks(text, images.length, (index) => {
    const number = kept.indexOf(images[index]!) + 1;
    return number > 0 ? imageMark(number) : '';
  });
  return { text: placeMarks(renumbered, kept.length), images: kept };
}

// A text edited outside the field: its marks may have moved or gone, their images follow.
export function remarked<T extends Image>(text: string, images: readonly T[]): Written<T> {
  const kept: T[] = [];
  const seen = new Set<number>();
  const renumbered = text.replace(/\[Image #(\d+)\]/g, (mark, digits: string) => {
    const number = Number(digits);
    const image = images[number - 1];
    if (!image || seen.has(number)) return mark;
    seen.add(number);
    return imageMark(kept.push(image));
  });
  return { text: renumbered, images: kept };
}
