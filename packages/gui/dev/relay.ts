import { type AddressInfo, connect } from 'node:net';
import { WebSocketServer } from 'ws';
import { createLineDecoder } from '@rucher/protocol';

// A WebSocket on 127.0.0.1 that relays each message to the server's socket: the browser cannot
// reach a Unix socket, and the real server opens no port.
export async function startRelay(
  socketPath: string,
  port: number,
): Promise<{ wss: WebSocketServer; url: string }> {
  const loopback = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port,
    verifyClient: ({ origin }: { origin: string }) => loopback.test(origin),
  });
  wss.on('connection', (ws) => {
    const socket = connect(socketPath);
    const decoder = createLineDecoder();
    socket.on('data', (chunk: Buffer) => {
      for (const line of decoder.push(chunk)) ws.send(line);
    });
    socket.on('close', () => ws.close());
    socket.on('error', () => ws.close());
    ws.on('message', (data: Buffer) => socket.write(`${data.toString()}\n`));
    ws.on('close', () => socket.end());
  });
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  return { wss, url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}` };
}
