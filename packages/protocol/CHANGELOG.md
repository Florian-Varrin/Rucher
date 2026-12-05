# @rucher/protocol

## 0.1.0-beta.0

### Minor Changes

- 81d5b5f: First release of `@rucher/protocol`, the protocol between Rucher clients and the Rucher server: JSON-RPC 2.0 over newline-delimited JSON with a line length limit, a registry of methods and events (final or draft), a client with `connectOrSpawn` that starts the server when none answers, and test fixtures. The root entry runs in browsers; socket transports are in `@rucher/protocol/node`.
