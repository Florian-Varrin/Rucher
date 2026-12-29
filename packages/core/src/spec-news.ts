import {
  renderSpecMapNews,
  rucherContextBlock,
  SPEC_MAP_MAX_CHARS,
  type SpecNewsLine,
  specReadNewsLine,
} from '@rucher/render';
import type { Carnet } from './carnet.ts';

export interface SpecNews {
  text: string;
  /** A message with the text ahead of it, inside the server's block it may open with. */
  ahead(message: string): string;
  /** Once the text is on its way to its reader. */
  told(): void;
  untold(): void;
}

// Under this, a map says too little: it waits for a delivery with more room.
const MIN_ROOM = 1000;

/** What a session, or one of its agents, has not been told of the specs it holds. */
export function specNews(
  carnet: Carnet,
  session: string,
  agent?: string,
  room = SPEC_MAP_MAX_CHARS,
): SpecNews | undefined {
  try {
    const map = agent === undefined ? carnet.specs.mapNews(session) : undefined;
    const reads = carnet.specs.readNews(session, { agent });
    const line = reads ? specReadNewsLine(reads.changes) : '';
    const left = Math.min(room, SPEC_MAP_MAX_CHARS) - line.length - 1;
    if (map && left < MIN_ROOM) return undefined;
    const parts = [map && renderSpecMapNews(map.added, map.changed, left), line].filter(Boolean);
    const told = () => {
      map?.told();
      reads?.told();
    };
    // A folder detached changes what is given and says nothing.
    if (!parts.length) {
      told();
      return undefined;
    }
    const text = parts.join('\n');
    const ahead = (message: string) =>
      message.startsWith('<rucher-context>\n')
        ? message.replace('\n</rucher-context>', () => `\n${text}\n</rucher-context>`)
        : `${rucherContextBlock([text])}\n\n${message}`;
    return { text, ahead, told, untold: () => reads?.untold() };
  } catch {
    // Neither a message nor a tool result fails for a spec.
    return undefined;
  }
}

export function queueSpecNews(carnet: Carnet, session: string, room?: number): void {
  const news = specNews(carnet, session, undefined, room);
  if (!news) return;
  const data: SpecNewsLine = { text: news.text };
  carnet.mainContext.enqueue(session, { kind: 'spec.news', data });
  news.told();
}
