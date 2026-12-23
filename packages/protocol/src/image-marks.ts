// An image stands in a message's text at its mark. Numbers go up through a conversation, and the
// marks of one message are found in the order of its images.
export const imageMark = (number: number): string => `[Image #${number}]`;

// `count` numbers from `first`.
export const imageRange = (count: number, first = 1): number[] =>
  Array.from({ length: count }, (_, at) => first + at);

// A count stands for the numbers from 1.
export type ImageNumbers = number | readonly number[];

const numbersOf = (images: ImageNumbers): readonly number[] =>
  typeof images === 'number' ? imageRange(images) : images;

export function imageMarks(text: string, images: ImageNumbers): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  let at = 0;
  for (const number of numbersOf(images)) {
    const mark = imageMark(number);
    const from = text.indexOf(mark, at);
    if (from < 0) break;
    at = from + mark.length;
    found.push({ from, to: at });
  }
  return found;
}

export function replaceImageMarks(
  text: string,
  images: ImageNumbers,
  by: (index: number) => string,
): string {
  let out = '';
  let at = 0;
  imageMarks(text, images).forEach((mark, index) => {
    out += text.slice(at, mark.from) + by(index);
    at = mark.to;
  });
  return out + text.slice(at);
}

// The message with its images numbered from `first`; any other number stays as written.
export function renumberImages<T extends { number?: number | undefined }>(
  text: string,
  images: readonly T[],
  first: number,
): { text: string; images: T[] } {
  const numbers = images.map((image, at) => image.number ?? at + 1);
  return {
    text: replaceImageMarks(text, numbers, (at) => imageMark(first + at)),
    images: images.map((image, at) => ({ ...image, number: first + at })),
  };
}

// A message as the conversation shows it: an image without a mark gets a line after the text.
export function shownMessage(text: string, images: ImageNumbers): string {
  const shown = text.trim();
  const unmarked = numbersOf(images).length - imageMarks(shown, images).length;
  return [shown, ...Array<string>(unmarked).fill('[image]')].filter(Boolean).join('\n');
}
