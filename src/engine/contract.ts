export interface Metadata {
  description?: string;
  annotations?: Record<string, unknown>;
  deprecated?: boolean;
  [key: string]: unknown;
}
export interface Schema extends Metadata {
  type?: string | string[];
  properties?: Record<string, Schema | boolean>;
  required?: string[];
  enum?: unknown[];
  items?: Schema | boolean | (Schema | boolean)[];
  additionalProperties?: Schema | boolean;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}
export interface Tool extends Metadata {
  name: string;
  inputSchema: Schema;
  outputSchema?: Schema;
}
export interface Resource extends Metadata {
  uri: string;
  name: string;
  mimeType?: string;
}
export interface Argument extends Metadata {
  name: string;
  required?: boolean;
}
export interface Prompt extends Metadata {
  name: string;
  arguments?: Argument[];
}
export interface Contract {
  version: 1;
  tools: Tool[];
  resources: Resource[];
  prompts: Prompt[];
}
export interface Lock extends Contract {
  digest: string;
}

export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byJSON = (a: unknown, b: unknown) => compare(JSON.stringify(a), JSON.stringify(b));

// Only schema sets are unordered. Arrays inside defaults, examples and tuple schemas are data.
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (object(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, ordered(value[k])]),
    );
  if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Non-finite JSON number');
  return value;
}
function schema(value: unknown): void {
  if (typeof value === 'boolean') return;
  if (!object(value)) throw Error('Invalid JSON Schema');
  for (const [key, child] of Object.entries(value)) {
    switch (key) {
      case 'type':
        if (typeof child === 'string') break;
      // fall through to the string set check
      case 'required':
        if (!Array.isArray(child) || !child.every((v) => typeof v === 'string'))
          throw Error(`Invalid schema ${key}`);
        child.sort();
        break;
      case 'enum':
      case 'oneOf':
      case 'allOf':
      case 'anyOf':
        if (!Array.isArray(child)) throw Error(`Invalid schema ${key}`);
        if (key !== 'enum') child.forEach(schema);
        child.sort(byJSON);
        break;
      case 'properties':
      case 'patternProperties':
      case '$defs':
      case 'definitions':
      case 'dependentSchemas':
        if (!object(child)) throw Error(`Invalid schema ${key}`);
        Object.values(child).forEach(schema);
        break;
      case 'items':
      case 'prefixItems':
        if (Array.isArray(child)) child.forEach(schema);
        else schema(child);
        break;
      case 'additionalProperties':
      case 'unevaluatedProperties':
      case 'contains':
      case 'not':
      case 'if':
      case 'then':
      case 'else':
        schema(child);
        break;
      case 'minimum':
      case 'maximum':
      case 'minLength':
      case 'maxLength':
        if (typeof child !== 'number') throw Error(`Invalid schema ${key}`);
    }
  }
}
function collection<T>(value: unknown, key: string, id: 'name' | 'uri' = 'name'): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error(`${key} must be an array`);
  const ids = new Set<string>();
  for (const item of value) {
    if (
      !object(item) ||
      typeof item.name !== 'string' ||
      !item.name ||
      typeof item[id] !== 'string' ||
      !item[id]
    )
      throw Error(`Invalid ${key} identity`);
    if (ids.has(item[id])) throw Error(`Duplicate ${key} ${id}: ${item[id]}`);
    ids.add(item[id]);
  }
  return value.sort((a, b) => compare(a[id], b[id]));
}
export function canonicalize(raw: unknown): Contract {
  if (!object(raw) || !['tools', 'resources', 'prompts'].some((k) => k in raw))
    throw Error('Expected an MCP contract with tools, resources or prompts');
  if (raw.version !== undefined && raw.version !== 1) throw Error('Unsupported MCP contract version');
  const tools = collection<Tool>(ordered(raw.tools), 'tools');
  const resources = collection<Resource>(ordered(raw.resources), 'resources', 'uri');
  const prompts = collection<Prompt>(ordered(raw.prompts), 'prompts');
  for (const tool of tools) {
    if (!object(tool.inputSchema)) throw Error(`Missing inputSchema for ${tool.name}`);
    schema(tool.inputSchema);
    if (tool.outputSchema !== undefined) {
      if (!object(tool.outputSchema)) throw Error(`Invalid outputSchema for ${tool.name}`);
      schema(tool.outputSchema);
    }
  }
  for (const prompt of prompts)
    if (prompt.arguments !== undefined) {
      prompt.arguments = collection(prompt.arguments, 'arguments');
    }
  return { version: 1, tools, resources, prompts };
}
