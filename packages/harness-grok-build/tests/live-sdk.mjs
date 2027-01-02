import { appendFileSync } from 'node:fs';
import * as sdk from '@cursor/sdk';

export * from '@cursor/sdk';

function note(entry) {
  const path = process.env.LIVE_SUMMARY_LOG;
  if (path) appendFileSync(path, `${JSON.stringify(entry)}\n`);
}

function wrapRun(run) {
  const stream = run.stream.bind(run);
  run.stream = async function* () {
    for await (const message of stream()) {
      if (message?.type === 'summary') {
        note({
          status: message.status,
          fallback: message.fallback === true,
          fallbackPresent: Object.hasOwn(message, 'fallback'),
        });
      }
      yield message;
    }
  };
  return run;
}

function wrapAgent(agent) {
  const summarize = agent.summarize.bind(agent);
  agent.summarize = async () => wrapRun(await summarize());
  return agent;
}

export const Agent = {
  create: async (...args) => wrapAgent(await sdk.Agent.create(...args)),
  resume: async (...args) => wrapAgent(await sdk.Agent.resume(...args)),
};
