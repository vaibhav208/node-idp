import type { Catalog, ModuleParam, ParamValue } from '@idp/pipeline-catalog';
import { STAGES } from '@idp/pipeline-catalog';

/** What the user arranged: module IDs (in any order) with optional parameter values. */
export interface ChosenModule {
  readonly id: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface ResolvedStep {
  readonly id: string;
  /** Every declared param, with defaults filled in. */
  readonly params: Readonly<Record<string, ParamValue>>;
}

export type Resolution =
  | { readonly ok: true; readonly steps: readonly ResolvedStep[] }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Why a value is not acceptable for a param, or undefined if it is. Never repeats the value. */
function paramProblem(param: ModuleParam, value: unknown): string | undefined {
  if (typeof value !== param.type) return `must be a ${param.type}`;
  if (typeof value === 'string') {
    if (param.options && !param.options.includes(value))
      return 'must be one of the allowed options';
    if (!param.options && param.pattern && !new RegExp(param.pattern).test(value)) {
      return 'has an invalid format';
    }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'must be a finite number';
    if (param.min !== undefined && value < param.min)
      return `must be at least ${String(param.min)}`;
    if (param.max !== undefined && value > param.max) return `must be at most ${String(param.max)}`;
  }
  return undefined;
}

/**
 * Check the user's choice against the catalogue and return the steps in run
 * order (by stage, then the order given). Reports every problem at once.
 * Rules: known modules, no duplicates unless repeatable, `requires` present,
 * params known and valid, and at least one `package` module (deploy needs an artifact).
 */
export function resolvePipeline(catalog: Catalog, chosen: readonly ChosenModule[]): Resolution {
  const problems: string[] = [];
  const counts = new Map<string, number>();
  const steps: { step: ResolvedStep; stage: number; index: number }[] = [];

  chosen.forEach((item, index) => {
    const manifest = catalog.modules.get(item.id);
    if (!manifest) {
      problems.push(`module #${String(index + 1)}: unknown module`);
      return;
    }
    const seen = (counts.get(item.id) ?? 0) + 1;
    counts.set(item.id, seen);
    if (seen === 2 && !manifest.repeatable) problems.push(`${item.id}: can be added only once`);

    const given = item.params ?? {};
    for (const key of Object.keys(given)) {
      if (!Object.hasOwn(manifest.params, key))
        problems.push(`${item.id}: unknown parameter "${key}"`);
    }
    const params: Record<string, ParamValue> = {};
    for (const [name, param] of Object.entries(manifest.params)) {
      const value = Object.hasOwn(given, name) ? given[name] : param.default;
      const problem = paramProblem(param, value);
      if (problem) problems.push(`${item.id}.${name}: ${problem}`);
      else params[name] = value as ParamValue;
    }
    steps.push({ step: { id: item.id, params }, stage: STAGES.indexOf(manifest.stage), index });
  });

  for (const id of counts.keys()) {
    for (const required of catalog.modules.get(id)?.requires ?? []) {
      if (!counts.has(required)) problems.push(`${id}: needs "${required}" in the pipeline`);
    }
  }
  if (!steps.some((s) => s.stage === STAGES.indexOf('package'))) {
    problems.push(
      'the pipeline needs a package module (such as upload-artifact) so there is something to deploy',
    );
  }

  if (problems.length > 0) return { ok: false, problems };
  steps.sort((a, b) => a.stage - b.stage || a.index - b.index);
  return { ok: true, steps: steps.map((s) => s.step) };
}
