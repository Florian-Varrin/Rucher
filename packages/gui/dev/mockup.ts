import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { describeTool } from '@rucher/harness-claude-code/sdk';
import { callTool, type ScriptOptions, type Stage, type Step } from './harness.ts';

// The scripted turns behind the mockup's state: what is typed, what the session and its agents
// answer, and the cues (files) that move the agents on.

export const TEXTS = {
  fix: 'Fix the video encoding, and get the new API schema reviewed.',
  plan: 'Start a plan to add the video player to the product page.',
  poster: 'Keep the poster image while it loads.',
  draft: 'Also think about mob',
  mobile: 'Also think about mobile, the player has to stay light.',
  colors: 'Match the player colors to this mockup.',
  relay: '@api-schema keep the old field, the iOS app still uses it',
  map: 'Map the website pages.',
};

export type Cue = 'tools' | 'questions' | 'findings' | 'permission' | 'applied';

export function cuePath(root: string, cue: Cue | 'never'): string {
  return join(root, 'cues', cue);
}

const MAIN_WINDOW = 200_000;

const PLAN = `## Plan

### Video player on the product page

A single player, placed in the product layout and loaded only when the video is visible.

### The component

- VideoPlayer.vue, with hls.js loaded on demand. Safari plays the stream without it.

### The layout

- layouts/product.vue gets the product video and reserves its space, to avoid layout shifts.

### The tests

- Playback, product without a video, and mobile display.

A single step: one agent is enough.
`;

const QUESTIONS = [
  {
    text: 'Which player for the streaming videos?',
    recommendation: 'hls.js',
    alternatives: ['Vidstack'],
  },
  {
    text: 'Where should the player go?',
    recommendation: 'In the product page',
    alternatives: ['In a shared component'],
  },
];

const FINDING = {
  severity: 'blocking',
  text: 'The purge clears the cache of every client, not just the right one.',
  route: 'send back',
};

function run(model: string, effort: string): Step {
  return { wait: 0, event: { type: 'run', model, effort } };
}

function context(tokens: number): Step {
  return {
    wait: 0,
    event: { type: 'context', tokens, window: MAIN_WINDOW, autoCompact: true },
  };
}

function call(stage: Stage, name: string, input: Record<string, string | boolean>): Step[] {
  const id = randomUUID();
  const tool = { type: 'tool' as const, id, name, ...describeTool(name, input) };
  return [
    { wait: 0, event: { ...tool, raw: input, status: 'started' } },
    { wait: stage.stepMs / 5, event: { ...tool, raw: null, status: 'done', output: 'ok' } },
    {
      wait: 0,
      run: () =>
        void stage.transcript.push({
          id: randomUUID(),
          at: new Date().toISOString(),
          role: 'assistant',
          text: '',
          tools: [{ ...tool, raw: input as Record<string, string>, status: 'done' }],
        }),
    },
  ];
}

const READS = [
  'pages/product/[id].vue',
  'layouts/product.vue',
  'composables/useVideo.ts',
  'components/ProductGallery.vue',
  'nuxt.config.ts',
  'package.json',
];

function mainTurn(said: string, stage: Stage, root: string): Step[] | undefined {
  const id = randomUUID();
  const opus = run('claude-opus-4-6', 'medium');
  const say = (text: string, tokens: number) => stage.reply(id, text, tokens, MAIN_WINDOW);
  const modify = (message: string) =>
    call(stage, 'mcp__rucher__agent_modify', { name: 'nuxt-player', message });
  if (said === TEXTS.fix) {
    return [
      opus,
      ...say(
        'encoder is fixing the encoding. api-audit is reviewing the work of api-schema.',
        84_000,
      ),
    ];
  }
  if (said === TEXTS.plan) {
    return [
      opus,
      ...stage.think(
        id,
        'The video belongs to the product, so the layout may be a better place than the page. Two choices are open, so a plan first.',
        7000,
      ),
      stage.until(cuePath(root, 'tools')),
      stage.drain(),
      ...READS.flatMap((file) => call(stage, 'Read', { file_path: file })),
      ...call(stage, 'Grep', { pattern: 'useVideo' }),
      ...call(stage, 'mcp__rucher__agent_create', {
        name: 'nuxt-player',
        kind: 'plan',
        fork: true,
      }),
      ...stage.reply(
        randomUUID(),
        'On it. nuxt-player is writing the plan, I’ll let you know if it has questions.',
        93_000,
        MAIN_WINDOW,
      ),
      {
        wait: 0,
        run: async () =>
          void (await callTool(stage.opts, 'agent_create', {
            name: 'nuxt-player',
            task: 'Add the video player to the product page',
            kind: 'plan',
            fork: true,
            job: 'Video player',
            mission: 'Plan the video player of the product page.',
          })),
      },
    ];
  }
  if (said === TEXTS.mobile) {
    return [
      opus,
      ...stage.think(
        id,
        'The plan already covers this with hls.js on demand. A reminder to the agent is enough.',
        3000,
      ),
      ...modify('keep the player light on mobile'),
      ...say(
        'Noted. The plan already loads hls.js on demand. I made that clear to nuxt-player.',
        110_000,
      ),
    ];
  }
  if (said.startsWith(TEXTS.colors)) {
    return [
      opus,
      ...modify('match player-mockup.png'),
      ...say('Done. nuxt-player has the mockup and will follow its colors.', 114_000),
    ];
  }
  if (said === 'Apply encoder.') {
    return [
      opus,
      ...call(stage, 'mcp__rucher__agent_step', { name: 'encoder', action: 'applied' }),
      ...say('encoder is applied. Nothing else is waiting on you.', 118_000),
    ];
  }
  if (said === TEXTS.map) return [opus, stage.until(cuePath(root, 'never'))];
  return undefined;
}

function agentTurn(said: string, stage: Stage, root: string): Step[] | undefined {
  const id = randomUUID();
  const forever = stage.until(cuePath(root, 'never'));
  const first = stage.transcript.filter((entry) => entry.role === 'user').length === 1;
  const end = (tokens: number) => stage.reply(id, 'Handed in.', tokens, MAIN_WINDOW);
  switch (stage.agent) {
    case 'encoder':
      if (!first) return undefined;
      return [
        run('claude-sonnet-4-6', 'medium'),
        context(36_000),
        stage.until(cuePath(root, 'permission')),
        stage.ask('pnpm test:e2e', (allow) => [
          ...(allow ? [stage.until(cuePath(root, 'applied'))] : []),
          stage.handIn('## Done\n\n- the encoding is fixed\n\n## Commit message\n\nFix it\n'),
          ...end(36_000),
        ]),
      ];
    case 'api-schema':
      if (first) {
        return [
          run('claude-sonnet-4-6', 'medium'),
          context(71_000),
          stage.handIn(
            '## Done\n\n- the new schema\n\n## Commit message\n\nAdd the new API schema\n',
          ),
          ...end(71_000),
        ];
      }
      return [context(71_000), forever];
    case 'api-audit':
      if (!first) return undefined;
      return [
        run('claude-opus-4-6', 'high'),
        context(52_000),
        stage.until(cuePath(root, 'findings')),
        stage.handIn('## Findings\n\nOne blocking.\n', { findings: [FINDING] }),
        ...end(52_000),
      ];
    case 'nuxt-player':
      if (first) {
        return [
          run('claude-opus-4-6', 'medium'),
          context(48_000),
          stage.until(cuePath(root, 'questions')),
          stage.handIn(PLAN, { questions: QUESTIONS }),
          ...end(48_000),
        ];
      }
      if (/plan was edited|approved/i.test(said)) {
        return [
          run('claude-opus-4-6', 'medium'),
          context(63_000),
          ...stage
            .reply(
              id,
              'I’ll start with the component, then plug it into the product layout.',
              63_000,
              MAIN_WINDOW,
            )
            .slice(0, -2),
          ...call(stage, 'Read', { file_path: 'layouts/product.vue' }),
          ...call(stage, 'Write', { file_path: 'components/VideoPlayer.vue' }),
          ...stage
            .reply(
              randomUUID(),
              'hls.js is loaded on demand. Safari doesn’t need it.',
              63_000,
              MAIN_WINDOW,
            )
            .slice(0, -2),
          ...call(stage, 'Bash', { command: 'pnpm test' }),
          forever,
        ];
      }
      return undefined;
    default:
      return undefined;
  }
}

export function mockupScript(root: string): NonNullable<ScriptOptions['script']> {
  return (said, stage) =>
    stage.opts.agent ? agentTurn(said, stage, root) : mainTurn(said, stage, root);
}
