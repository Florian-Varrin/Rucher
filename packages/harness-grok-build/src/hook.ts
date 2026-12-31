// The command Grok runs around each tool call: it asks the agent's process. Before a call it refuses
// unless it is told otherwise; after one it only brings what is to be read with the result. Node runs this file as it is, and it never logs: the call names the account.
import { connect } from 'node:net';

const UNCHECKED = 'Rucher could not check this call, so it is refused.';

const [socketPath = '', timeoutMs = '25000'] = process.argv.slice(2);

let answered = false;
// Unknown until the payload is read: a call not yet made is what must be refused.
let event: unknown;

function write(output: unknown): void {
  if (answered) return;
  answered = true;
  process.stdout.write(JSON.stringify(output), () => process.exit(0));
}

function answer(deny: string | undefined, input?: unknown): void {
  // The call is made already: there is nothing left to refuse.
  if (event === 'postToolUse') return write({});
  const reason = deny || UNCHECKED;
  write(
    deny === undefined
      ? { permission: 'allow', ...(input === undefined ? {} : { updated_input: input }) }
      : { permission: 'deny', user_message: reason, agent_message: reason },
  );
}

async function ask(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const given = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  event = given.hook_event_name;
  // Nothing else of the payload leaves this process.
  const call = {
    event: given.hook_event_name,
    tool: given.tool_name,
    input: given.tool_input,
    cwd: given.cwd,
    id: given.tool_use_id,
    server: given.mcp_server_name,
  };
  const socket = connect(socketPath);
  let reply = '';
  socket.setEncoding('utf8');
  socket.on('data', (data) => {
    reply += data;
    if (!reply.includes('\n')) return;
    const { allow, deny, input, context } = JSON.parse(reply) as {
      allow?: boolean;
      deny?: string;
      input?: unknown;
      context?: string;
    };
    if (event === 'postToolUse') write(context ? { additional_context: context } : {});
    else if (allow === true) answer(undefined, input);
    else answer(deny ?? UNCHECKED);
  });
  socket.on('error', () => answer(UNCHECKED));
  socket.on('close', () => answer(UNCHECKED));
  socket.write(`${JSON.stringify(call)}\n`);
}

setTimeout(() => answer(UNCHECKED), Number(timeoutMs));
process.on('uncaughtException', () => answer(UNCHECKED));
void ask().catch(() => answer(UNCHECKED));
