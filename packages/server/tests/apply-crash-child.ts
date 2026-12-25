// Run as its own process, so a wrapped git can kill it in the middle of a write.
import { ApplyEngine, openCarnetStore } from '@rucher/core';

const [id] = process.argv.slice(2);
const store = openCarnetStore({ env: process.env });
const engine = new ApplyEngine(store, { env: process.env });
if (id === 'recover') await engine.recover();
else if (process.argv[3] === 'revert') await engine.revert(Number(id));
else await engine.run(Number(id));
store.close();
