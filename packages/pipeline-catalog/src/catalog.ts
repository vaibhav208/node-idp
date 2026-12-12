import { moduleManifest, STAGES } from './schema.ts';
import type { ModuleManifest } from './schema.ts';

export interface Catalog {
  readonly modules: ReadonlyMap<string, ModuleManifest>;
}

export class CatalogError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`invalid pipeline catalogue: ${problems.join('; ')}`);
    this.name = 'CatalogError';
    this.problems = problems;
  }
}

/**
 * Build a catalogue from already-parsed manifests (`source` names the folder, for error text).
 * Checks: shape, folder name = id, unique ids, `requires` exist and are not in a later stage, no cycles.
 */
export function buildCatalog(entries: readonly { source: string; manifest: unknown }[]): Catalog {
  const problems: string[] = [];
  const modules = new Map<string, ModuleManifest>();

  for (const { source, manifest } of entries) {
    const parsed = moduleManifest.safeParse(manifest);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push(`${source}: ${issue.path.join('.') || '(root)'}: ${issue.message}`);
      }
      continue;
    }
    if (parsed.data.id !== source)
      problems.push(`${source}: id "${parsed.data.id}" must equal the folder name`);
    if (modules.has(parsed.data.id)) problems.push(`${source}: duplicate id "${parsed.data.id}"`);
    modules.set(parsed.data.id, parsed.data);
  }

  const rank = (id: string) => STAGES.indexOf(modules.get(id)?.stage ?? 'setup');
  for (const [id, manifest] of modules) {
    for (const required of manifest.requires) {
      if (!modules.has(required)) problems.push(`${id}: requires unknown module "${required}"`);
      else if (rank(required) > rank(id))
        problems.push(`${id}: requires "${required}", which runs later`);
    }
  }
  // A cycle needs two modules in the same stage requiring each other (later stages are rejected above).
  for (const [id, manifest] of modules) {
    for (const required of manifest.requires) {
      if (modules.get(required)?.requires.includes(id))
        problems.push(`${id}: circular requires with "${required}"`);
    }
  }

  if (problems.length > 0) throw new CatalogError(problems);
  return { modules };
}
