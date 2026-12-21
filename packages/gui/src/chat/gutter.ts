import type { ViewItem } from './thread.ts';

// The human's first line of an agent's thread is its brief.
export function gutterLabel(item: ViewItem, who: string, agent: boolean, brief: boolean): string {
  switch (item.kind) {
    case 'message':
      if (item.role !== 'user') return who;
      return agent && brief ? '#' : '›';
    case 'event':
    case 'context':
      return 'server';
    case 'notice':
      return '!';
    case 'agent':
      return item.agent;
    case 'tools':
    case 'work':
      return '';
  }
}
