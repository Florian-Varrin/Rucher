// The command Grok runs before each tool call: it asks the agent's process, and refuses unless it
// is told otherwise. Node runs this file as it is, and it never logs: the call names the account.
import { connect } from 'node:net';

const UNCHECKED = 'Rucher could not check this call, so it is refused.';

const [socketPath = '', timeoutMs = '25000'] = process.argv.slice(2);

let answered = false;

function answer(deny: string | undefined, input?: unknown): void {
  if (answered) return;
  answered = true;
  const reason = deny || UNCHECKED;
  const verdict =
    deny === undefined
      ? { permission: 'allow', ...(input === undefined ? {} : { updated_input: input }) }
      : { permission: 'deny', user_message: reason, agent_message: reason };
  process.stdout.write(JSON.stringify(verdict), () => process.exit(0));
}

async function ask(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const given = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  // Nothing else of the payload leaves this process.
  const call = {
    event: given.hook_event_name,
    tool: given.tool_name,
    input: given.tool_input,
    cwd: given.cwd,
    server: given.mcp_server_name,
  };
  const socket = connect(socketPath);
  let reply = '';
  socket.setEncoding('utf8');
  socket.on('data', (data) => {
    reply += data;
    if (!reply.includes('\n')) return;
    const { allow, deny, input } = JSON.parse(reply) as {
      allow?: boolean;
      deny?: string;
      input?: unknown;
    };
    if (allow === true) answer(undefined, input);
    else answer(deny ?? UNCHECKED);
  });
  socket.on('error', () => answer(UNCHECKED));
  socket.on('close', () => answer(UNCHECKED));
  socket.write(`${JSON.stringify(call)}\n`);
}

setTimeout(() => answer(UNCHECKED), Number(timeoutMs));
process.on('uncaughtException', () => answer(UNCHECKED));
void ask().catch(() => answer(UNCHECKED));
