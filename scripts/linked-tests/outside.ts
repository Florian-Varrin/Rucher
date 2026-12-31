import { parseSync } from 'vite-plus';

type Node = { type: string; start: number; end: number } & Record<string, unknown>;

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';

const isFunction = (value: unknown): boolean =>
  isNode(value) && /^(Arrow)?Function(Expression|Declaration)$|^ArrowFunction/.test(value.type);

// A named function with what declares it, or what holds no runtime value of its own.
function covers(node: Node): boolean {
  switch (node.type) {
    case 'FunctionDeclaration':
    case 'TSInterfaceDeclaration':
    case 'TSTypeAliasDeclaration':
      return true;
    case 'ImportDeclaration':
      return (node.specifiers as unknown[]).length > 0;
    case 'VariableDeclaration':
      return (node.declarations as Node[]).every(({ init }) => isFunction(init));
    case 'MethodDefinition':
    case 'PropertyDefinition':
    case 'Property':
      return isFunction(node.value);
    case 'ExportNamedDeclaration':
    case 'ExportDefaultDeclaration':
      return isNode(node.declaration) && covers(node.declaration);
    default:
      return false;
  }
}

function spans(value: unknown, found: Node[]): Node[] {
  if (Array.isArray(value)) for (const item of value) spans(item, found);
  else if (typeof value === 'object' && value !== null) {
    if (isNode(value) && covers(value)) found.push(value);
    else for (const child of Object.values(value)) spans(child, found);
  }
  return found;
}

/** The lines, among the given ones, that hold code outside functions; undefined when unparsable. */
export function outsideLines(
  name: string,
  source: string,
  lines: readonly number[],
): number[] | undefined {
  if (!/\.[cm]?[jt]sx?$/.test(name)) return undefined;
  const { program, comments, errors } = parseSync(name, source);
  if (errors.length) return undefined;
  let code = source;
  for (const { start, end } of comments) {
    const blank = code.slice(start, end).replace(/[^\n]/g, ' ');
    code = code.slice(0, start) + blank + code.slice(end);
  }
  const functions = spans(program, []);
  const all = code.split('\n');
  const offsets = [0];
  for (const line of all) offsets.push(offsets.at(-1)! + line.length + 1);
  return lines.filter((number) => {
    const line = all[number - 1] ?? '';
    if (/^[\s{}()[\];,]*$/.test(line)) return false;
    const start = offsets[number - 1]! + line.length - line.trimStart().length;
    const end = offsets[number - 1]! + line.replace(/[\s,;]+$/, '').length;
    return !functions.some((span) => span.start <= start && span.end >= end);
  });
}
