import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { buildCatalog, CatalogError } from './catalog.ts';
import type { Catalog } from './catalog.ts';

/** Read every `<dir>/<id>/module.yaml` (folders without one, like `schema/`, are skipped). */
export function loadCatalog(dir: string): Catalog {
  const entries: { source: string; manifest: unknown }[] = [];
  const problems: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const folder = join(dir, name);
    if (!statSync(folder).isDirectory()) continue;
    let text: string;
    try {
      text = readFileSync(join(folder, 'module.yaml'), 'utf8');
    } catch {
      continue;
    }
    try {
      entries.push({ source: name, manifest: parse(text, { schema: 'core' }) as unknown });
    } catch {
      problems.push(`${name}: module.yaml is not valid YAML`);
    }
  }
  if (problems.length > 0) throw new CatalogError(problems);
  return buildCatalog(entries);
}
