import type { DefinedTypeNode, PdaNode, ProgramNode, RootNode, StructTypeNode } from 'codama';
import { pascal } from './naming.js';

export interface RenderKotlinOptions {
  /** Base Kotlin package for the generated client (e.g. "codama.generated.token"). */
  packageName: string;
  /**
   * Optional shared Kotlin package for DataIo.kt (DataWriter, DataReader, hex).
   * When omitted, DataIo.kt is generated as `internal` inside `packageName`.
   * When set, DataIo.kt is generated as `public` inside `runtimePackage` (unless
   * `emitRuntime` is false) and imported by all generated files, avoiding duplication
   * when an app uses multiple Solana programs.
   */
  runtimePackage?: string;
  /**
   * Whether to emit `DataIo.kt` into `runtimePackage`. Defaults to true.
   * Set to false when generating subsequent programs that share an already-emitted runtime.
   */
  emitRuntime?: boolean;
  /** Delete the target package directory before writing files. Defaults to true. */
  deleteFolderBeforeRendering?: boolean;
}

export interface NormalizedProgram {
  readonly name: string;
  readonly publicKey: string;
  readonly docs?: readonly string[];
  readonly accounts: readonly any[];
  readonly instructions: readonly any[];
  readonly definedTypes: readonly DefinedTypeNode[];
  readonly errors: readonly any[];
  readonly pdas: readonly PdaNode[];
}

export function withLists(p: ProgramNode | Record<string, any>): NormalizedProgram {
  return {
    accounts: [],
    instructions: [],
    definedTypes: [],
    errors: [],
    pdas: [],
    ...(p as any),
  };
}

export interface PdaInfo {
  readonly pda: PdaNode;
  readonly program: NormalizedProgram;
  readonly fnName: string;
  readonly variableSeeds: readonly { name: string; ktType: string }[];
}

export class RenderContext {
  readonly root: RootNode;
  readonly program: NormalizedProgram;
  readonly additionalPrograms: readonly NormalizedProgram[];
  readonly basePackage: string;
  readonly runtimePackage: string;
  readonly emitRuntime: boolean;
  readonly programName: string;
  readonly programObject: string;
  readonly definedTypes: Map<string, DefinedTypeNode>;
  readonly inlineStructs: Array<{ name: string; struct: StructTypeNode }> = [];
  readonly pdaMap = new Map<string, PdaInfo>();
  readonly unsupported: string[] = [];
  private varCounter = 0;

  constructor(root: RootNode, options: RenderKotlinOptions) {
    this.root = root;
    this.program = withLists(root.program);
    this.additionalPrograms = (root.additionalPrograms || []).map(withLists);
    this.basePackage = options.packageName;
    this.runtimePackage = options.runtimePackage || options.packageName;
    this.emitRuntime = options.emitRuntime ?? true;
    this.programName = pascal(this.program.name);
    // "squadsMultisigProgram" -> SquadsMultisigProgram, "token" -> TokenProgram (no "ProgramProgram").
    this.programObject = this.programName.endsWith('Program')
      ? this.programName
      : `${this.programName}Program`;
    this.definedTypes = new Map(this.program.definedTypes.map((t) => [t.name, t]));
  }

  freshVar(): string {
    return `v${this.varCounter++}`;
  }

  get runtimeImports(): string[] {
    return [
      `${this.runtimePackage}.DataReader`,
      `${this.runtimePackage}.DataWriter`,
      `${this.runtimePackage}.hex`,
    ];
  }
}
