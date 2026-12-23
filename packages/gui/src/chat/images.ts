import {
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_TYPES,
  CHAT_IMAGES_MAX,
  CHAT_IMAGES_MAX_TOTAL_BYTES,
  type ChatImage,
} from '@rucher/protocol';

export interface PendingImage extends ChatImage {
  id: string;
  bytes: number;
}

const MB = 1024 * 1024;

export function isImageType(type: string): type is ChatImage['mediaType'] {
  return (CHAT_IMAGE_TYPES as readonly string[]).includes(type);
}

// null when the image can join the pending ones, else why it cannot.
export function imageProblem(
  pending: readonly { bytes: number }[],
  candidate: { type: string; size: number },
): string | null {
  if (!isImageType(candidate.type))
    return `Images must be png, jpeg, gif or webp, not ${candidate.type || 'unknown'}.`;
  if (pending.length >= CHAT_IMAGES_MAX) return `At most ${CHAT_IMAGES_MAX} images per message.`;
  if (candidate.size > CHAT_IMAGE_MAX_BYTES)
    return `An image is at most ${CHAT_IMAGE_MAX_BYTES / MB} MB.`;
  const total = pending.reduce((sum, image) => sum + image.bytes, 0) + candidate.size;
  if (total > CHAT_IMAGES_MAX_TOTAL_BYTES)
    return `Images are at most ${CHAT_IMAGES_MAX_TOTAL_BYTES / MB} MB in all.`;
  return null;
}

// The images of a failed send come back first; those pasted meanwhile follow within the limits.
export function mergeImages(
  restored: readonly PendingImage[],
  added: readonly PendingImage[],
): { kept: PendingImage[]; dropped: number } {
  const kept = [...restored];
  let dropped = 0;
  for (const image of added) {
    if (imageProblem(kept, { type: image.mediaType, size: image.bytes })) dropped++;
    else kept.push(image);
  }
  return { kept, dropped };
}

// `first`: the number of the first mark in the text they go with.
export function toChatImages(pending: readonly PendingImage[], first = 1): ChatImage[] {
  return pending.map(({ mediaType, data }, at) => ({
    mediaType,
    data,
    ...(first === 1 ? {} : { number: first + at }),
  }));
}

export function imageUrl(image: ChatImage): string {
  return `data:${image.mediaType};base64,${image.data}`;
}

export function clipboardImages(data: DataTransfer | null): File[] {
  return Array.from(data?.items ?? [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .flatMap((item) => item.getAsFile() ?? []);
}

export function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve((typeof reader.result === 'string' ? reader.result : '').replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('Cannot read the image.'));
    reader.readAsDataURL(file);
  });
}

// The bytes a base64 text stands for.
export function byteSize(data: string): number {
  return Math.floor((data.length * 3) / 4);
}
