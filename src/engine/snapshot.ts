import { createHash } from 'node:crypto';
import { canonicalize, type Lock } from './contract';

export function snapshot(raw: unknown): Lock {
  const contract = canonicalize(raw);
  const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(contract)).digest('hex');
  return { ...contract, digest };
}
