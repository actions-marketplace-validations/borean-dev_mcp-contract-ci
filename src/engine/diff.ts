import { compare, object, type Contract, type Metadata, type Schema } from './contract';

export type Severity = 'breaking' | 'warning' | 'safe';
export interface Change {
  severity: Severity;
  rule: string;
  path: string;
  message: string;
}
export interface Report {
  changes: Change[];
  summary: Record<Severity, number>;
}
export interface Policy {
  strict?: boolean;
  ignoreDescriptions?: boolean;
  allowPaths?: string[];
}
export function policy(value: unknown): Policy {
  if (!object(value)) throw Error('Expected a policy object');
  for (const [k, v] of Object.entries(value)) {
    if (
      k === 'allowPaths'
        ? Array.isArray(v) && v.every((p) => typeof p === 'string' && p.startsWith('/'))
        : (k === 'strict' || k === 'ignoreDescriptions') && typeof v === 'boolean'
    )
      continue;
    throw Error(`Invalid policy setting: ${k}`);
  }
  return value;
}

const escape = (id: string) => id.replaceAll('~', '~0').replaceAll('/', '~1');
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function typesFit(sub?: string | string[], sup?: string | string[]) {
  if (sup === undefined) return true;
  if (sub === undefined) return false;
  const allowed = new Set([sup].flat());
  return [sub].flat().every((t) => allowed.has(t) || (t === 'integer' && allowed.has('number')));
}

/** Inputs must still accept old calls. Outputs must still satisfy old consumers. */
export function diff(before: Contract, after: Contract, options: Policy = {}): Report {
  const changes: Change[] = [];
  const summary = { breaking: 0, warning: 0, safe: 0 };
  function add(severity: Severity, rule: string, path: string, message: string) {
    if (options.allowPaths?.some((p) => path === p || path.startsWith(p + '/'))) return;
    if (options.strict && severity === 'warning') severity = 'breaking';
    changes.push({ severity, rule, path, message });
    summary[severity]++;
  }
  function metadata(a: Metadata, b: Metadata, path: string) {
    const clean = (s?: string) =>
      String(s ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/[.!]$/, '');
    if (!options.ignoreDescriptions && clean(a.description) !== clean(b.description))
      add('warning', 'description.changed', path + '/description', 'Description changed');
    if (!(a.deprecated || a.annotations?.deprecated) && (b.deprecated || b.annotations?.deprecated))
      add('warning', 'deprecated.added', path, 'Marked deprecated');
  }
  function schemas(a: Schema | boolean, b: Schema | boolean, path: string, output = false) {
    const side = output ? 'output' : 'input';
    const level = (restricts: boolean): Severity => (restricts === output ? 'safe' : 'breaking');
    if (typeof a === 'boolean' || typeof b === 'boolean') {
      if (a !== b)
        add(level(b === false || a === true), side + '.schema', path, 'Boolean schema changed');
      return;
    }
    metadata(a, b, path);
    if (!equal(a.default, b.default))
      add('warning', 'default.changed', path + '/default', 'Default value changed');
    if (!equal(a.type, b.type)) {
      const ok = output ? typesFit(b.type, a.type) : typesFit(a.type, b.type);
      add(
        ok ? 'safe' : 'breaking',
        side + '.type',
        path + '/type',
        `Type changed from ${a.type ?? 'any'} to ${b.type ?? 'any'}`,
      );
    }
    const oldValues = 'const' in a ? [a.const] : a.enum;
    const newValues = 'const' in b ? [b.const] : b.enum;
    if (!equal(oldValues, newValues)) {
      const [source, target] = output ? [newValues, oldValues] : [oldValues, newValues];
      const allowed = new Set(target?.map((x) => JSON.stringify(x)));
      const ok = !target || source?.every((x) => allowed.has(JSON.stringify(x)));
      add(
        ok ? 'safe' : 'breaking',
        side + '.enum',
        path + '/enum',
        ok
          ? 'Compatible enum change'
          : output
            ? 'Output may return new enum values'
            : 'Previously accepted values excluded',
      );
    }
    for (const key of [
      'minimum',
      'maximum',
      'minLength',
      'maxLength',
      'minItems',
      'maxItems',
      'minProperties',
      'maxProperties',
      'exclusiveMinimum',
      'exclusiveMaximum',
    ] as const) {
      const x = a[key],
        y = b[key];
      if (x === y) continue;
      const min = key.toLowerCase().includes('min');
      const tighter =
        y !== undefined && (x === undefined || (min ? Number(y) > Number(x) : Number(y) < Number(x)));
      add(
        level(tighter),
        side + '.' + key,
        path + '/' + key,
        `${key}: ${x ?? 'unset'} → ${y ?? 'unset'}`,
      );
    }
    const ap = a.additionalProperties ?? true,
      bp = b.additionalProperties ?? true;
    if (typeof ap === 'boolean' && typeof bp === 'boolean') {
      if (ap !== bp)
        add(
          level(!bp),
          side + '.additionalProperties',
          path + '/additionalProperties',
          bp ? 'Extra fields allowed' : 'Extra fields forbidden',
        );
    } else schemas(ap, bp, path + '/additionalProperties', output);
    const oldRequired = new Set(a.required),
      newRequired = new Set(b.required);
    const fields = new Set([
      ...Object.keys(a.properties ?? {}),
      ...Object.keys(b.properties ?? {}),
      ...oldRequired,
      ...newRequired,
    ]);
    for (const key of fields) {
      const sub = path + '/properties/' + escape(key);
      const x = a.properties && Object.hasOwn(a.properties, key) ? a.properties[key] : undefined;
      const y = b.properties && Object.hasOwn(b.properties, key) ? b.properties[key] : undefined;
      const was = oldRequired.has(key),
        now = newRequired.has(key);
      if ((x !== undefined || was) && y === undefined && !now) {
        add(
          output || was ? 'breaking' : 'warning',
          side + '.removed',
          sub,
          `${output ? 'Output field' : was ? 'Required input' : 'Optional input'} removed`,
        );
      } else if (x === undefined && !was && (y !== undefined || now)) {
        add(
          !output && now ? 'breaking' : 'safe',
          side + '.added',
          sub,
          `${output ? 'Output field' : now ? 'Required input' : 'Optional input'} added`,
        );
      } else {
        if (was !== now)
          add(
            level(now),
            side + '.required',
            sub,
            now ? 'Field is now required' : 'Field is no longer required',
          );
        schemas(x ?? true, y ?? true, sub, output);
      }
    }
    if (Array.isArray(a.items) || Array.isArray(b.items)) {
      if (!equal(a.items, b.items))
        add('warning', 'tuple.changed', path + '/items', 'Tuple schema changed; review compatibility');
    } else if (a.items !== undefined || b.items !== undefined)
      schemas(a.items ?? true, b.items ?? true, path + '/items', output);
    for (const key of [
      '$ref',
      '$defs',
      'definitions',
      'oneOf',
      'allOf',
      'anyOf',
      'not',
      'if',
      'then',
      'else',
      'pattern',
      'format',
      'patternProperties',
      'prefixItems',
      'multipleOf',
      'uniqueItems',
      'contains',
      'unevaluatedProperties',
      'dependentRequired',
      'dependentSchemas',
    ]) {
      if (!equal(a[key], b[key]))
        add('warning', 'schema.review', path + '/' + key, `${key} changed; review compatibility`);
    }
  }
  function entities<T extends Metadata>(
    kind: string,
    path: string,
    a: T[],
    b: T[],
    id: (item: T) => string,
    visit: (x: T, y: T, p: string) => void,
  ) {
    const next = new Map(b.map((v) => [id(v), v]));
    for (const x of a) {
      const key = id(x),
        p = path + '/' + escape(key),
        y = next.get(key);
      if (!y)
        add(
          kind === 'argument' && !x.required ? 'warning' : 'breaking',
          kind + '.removed',
          p,
          `${kind} removed`,
        );
      else {
        metadata(x, y, p);
        visit(x, y, p);
        next.delete(key);
      }
    }
    for (const [key, y] of next) {
      const required = kind === 'argument' && y.required;
      add(
        required ? 'breaking' : 'safe',
        kind + '.added',
        path + '/' + escape(key),
        `${required ? 'Required ' : ''}${kind} added`,
      );
    }
  }
  entities(
    'tool',
    '/tools',
    before.tools,
    after.tools,
    (t) => t.name,
    (a, b, p) => {
      schemas(a.inputSchema, b.inputSchema, p + '/inputSchema');
      if (a.outputSchema && b.outputSchema)
        schemas(a.outputSchema, b.outputSchema, p + '/outputSchema', true);
      else if (a.outputSchema || b.outputSchema)
        add(
          b.outputSchema ? 'safe' : 'breaking',
          'output.schema',
          p + '/outputSchema',
          b.outputSchema ? 'Output schema added' : 'Output schema removed',
        );
    },
  );
  entities(
    'resource',
    '/resources',
    before.resources,
    after.resources,
    (r) => r.uri,
    (a, b, p) => {
      if (a.mimeType !== b.mimeType)
        add(
          a.mimeType ? 'breaking' : 'safe',
          'resource.mimeType',
          p + '/mimeType',
          'Resource MIME type changed',
        );
      if (a.name !== b.name) add('warning', 'resource.name', p + '/name', 'Resource name changed');
    },
  );
  entities(
    'prompt',
    '/prompts',
    before.prompts,
    after.prompts,
    (t) => t.name,
    (a, b, p) => {
      entities(
        'argument',
        p + '/arguments',
        a.arguments ?? [],
        b.arguments ?? [],
        (arg) => arg.name,
        (x, y, key) => {
          if (!!x.required !== !!y.required)
            add(
              y.required ? 'breaking' : 'safe',
              'argument.required',
              key,
              y.required ? 'Argument now required' : 'Argument now optional',
            );
        },
      );
    },
  );
  const priority = { breaking: 0, warning: 1, safe: 2 };
  changes.sort(
    (a, b) =>
      priority[a.severity] - priority[b.severity] || compare(a.path, b.path) || compare(a.rule, b.rule),
  );
  return { changes, summary };
}
