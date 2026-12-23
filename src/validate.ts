import type { RenderContext } from './context.js';
import { KOTLIN_KEYWORDS } from './naming.js';
import { base58Hex } from './types.js';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const isAddress = (text: string): boolean => base58Hex(text)?.length === 64;

/** Names and addresses end up in file paths and in code, so anything unusual is refused before rendering. */
export function checkNames(ctx: RenderContext): void {
  const visit = (node: any): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node !== 'object' || node === null) return;
    if (typeof node.kind === 'string') {
      for (const key of ['name', 'variant', 'enum'] as const) {
        if (typeof node[key] === 'string' && !IDENTIFIER.test(node[key])) {
          ctx.unsupported.push(`${key} ${JSON.stringify(node[key])} (${node.kind})`);
        }
      }
      if (typeof node.publicKey === 'string' && !isAddress(node.publicKey)) {
        ctx.unsupported.push(`address ${JSON.stringify(node.publicKey)} (${node.kind})`);
      }
      if (node.kind === 'pdaNode' && node.programId !== undefined && !isAddress(node.programId)) {
        ctx.unsupported.push(`address ${JSON.stringify(node.programId)} (pdaNode)`);
      }
    }
    Object.values(node).forEach(visit);
  };
  const { name, publicKey, accounts, instructions, definedTypes, errors, pdas } = ctx.program;
  visit([{ kind: 'programNode', name, publicKey }, accounts, instructions, definedTypes, errors, pdas]);
  for (const p of ctx.additionalPrograms) visit([{ kind: 'programNode', name: p.name, publicKey: p.publicKey }, p.pdas]);
}

export function checkPackage(name: string): void {
  if (!name.split('.').every((part) => IDENTIFIER.test(part) && !KOTLIN_KEYWORDS.has(part))) {
    throw new Error(`"${name}" is not a Kotlin package name (example: com.example.generated.token)`);
  }
}
