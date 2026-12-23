# @rucher/protocol

The protocol between the Rucher server and its clients (GUI, CLI, mobile, external tasks): JSON-RPC 2.0, one message per line (NDJSON), over a Unix socket (a named pipe on Windows) locally and a WebSocket remotely.

- **Root entry** (browser-safe): envelopes, framing, error codes, the method and event registry with their zod schemas, the transport-agnostic client, the chat input parser, and the harness types.
- **`@rucher/protocol/node`**: the Unix socket transport and `connectOrSpawn`, which starts the server when none answers.
- **`@rucher/protocol/fixtures/*`**: example exchanges, valid against the schemas, for clients built before a server runs.

```ts
import { connectOrSpawn } from '@rucher/protocol/node';

const client = await connectOrSpawn({
  socketPath,
  clientInfo: { name: 'my-client' },
  spawn: startServer,
});
const status = await client.request('server.status', {});
```

## Registry

Every method and event name is reserved in `METHODS` and `EVENTS`. An entry is either `final` (its zod schema is fixed) or `draft` (the name is reserved; `filledBy` names the work that writes its schema). The harness types (`Harness`, `HarnessId`, `HARNESS_IDS`, `Capabilities`, `StartOpts`, `Runner`, `RunnerEvent`) are unstable until the server's first adapter ships.

Carnet state (agents, questions, findings, discussions, the Main line) reaches clients only through the `changes` event; the other events carry what Carnet does not hold. `PARITY` maps each final method to the action it calls and the MCP tool a server main gets for it.

Commands carry an `actor` (`human`, `decider` or `supervisor`) set by the server from the connection, never by the client.

## Development

```bash
vp test
vp check
vp pack
```
