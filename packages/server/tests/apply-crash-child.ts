// Run as its own process, so a wrapped git can kill it in the middle of a write.
import { flushCompileCache } from 'node:module';
import { ApplyEngine, openCarnetStore } from '@rucher/core';
import type { ApplyChoice } from '@rucher/protocol';

// The kill leaves no exit to write the cache at.
flushCompileCache();
const [id, ...rest] = process.argv.slice(2);
const store = openCarnetStore({ env: process.env });
const engine = new ApplyEngine(store, { env: process.env });
if (id === 'recover') await engine.recover();
else if (id === 'commit') await engine.commit(rest[0]!);
else if (id === 'resolve') {
  await engine.resolve(rest[0]!, { agent: rest[1]!, choice: rest[2] as ApplyChoice });
} else if (id === 'unapply') await engine.unapply(rest[0]!, rest[1]!);
else if (rest[0] === 'revert') await engine.revert(Number(id));
else await engine.run(Number(id));
store.close();
