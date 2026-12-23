// An image stands in a message's text at its mark. Image N is mark N, found in order.
export const imageMark = (number: number): string => `[Image #${number}]`;

export function imageMarks(text: string, images: number): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  let at = 0;
  for (let number = 1; number <= images; number++) {
    const mark = imageMark(number);
    const from = text.indexOf(mark, at);
    if (from < 0) break;
    at = from + mark.length;
    found.push({ from, to: at });
  }
  return found;
}

// A message as the conversation shows it: an image without a mark gets a line after the text.
export function shownMessage(text: string, images: number): string {
  const shown = text.trim();
  const unmarked = images - imageMarks(shown, images).length;
  return [shown, ...Array<string>(unmarked).fill('[image]')].filter(Boolean).join('\n');
}
