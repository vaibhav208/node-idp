// Package layering for the IDP monorepo, checked by `pnpm deps:check`.
// To change a layer, edit ALLOW (and the table in CLAUDE.md / docs/ARCHITECTURE.md §5).

/** Which internal packages each package may import. Anything else under packages/ is forbidden. */
const ALLOW = {
  orchestrator: ['domain', 'events', 'logger', 'telemetry'],
  'pipeline-engine': ['domain', 'pipeline-catalog'],
  'pipeline-catalog': ['domain', 'config', 'logger'],
  renderers: ['domain'],
  db: ['config', 'logger'],
  queue: ['config', 'logger'],
  events: ['config', 'logger'],
  telemetry: ['config'],
  domain: ['contracts'],
  contracts: [],
  config: [],
  logger: [],
  tooling: [],
};
/** Every provider (packages/providers/*) may import these, never another provider. */
const PROVIDER_ALLOW = ['domain', 'config', 'logger', 'telemetry', 'renderers'];
/** apps/web may import only these; other apps may import any package. */
const WEB_ALLOW = ['contracts'];
/** Pure packages: no Node built-ins. */
const PURE = ['contracts', 'domain', 'renderers', 'pipeline-engine'];

// @idp/tooling holds build-time config (ESLint, tsconfig). Any package's config
// files may import it; runtime src/ code never may (rule tooling-not-at-runtime).
const TOOLING = 'tooling';

const alt = (names) => names.join('|');

const layerRules = Object.entries(ALLOW).map(([pkg, allowed]) => ({
  name: `layer-${pkg}`,
  comment: `${pkg} may import only: ${allowed.length ? allowed.join(', ') : 'no internal packages'}`,
  severity: 'error',
  from: { path: `^packages/${pkg}/` },
  to: { path: '^(packages|apps)/', pathNot: `^packages/(${alt([pkg, TOOLING, ...allowed])})/` },
}));

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    ...layerRules,
    {
      name: 'layer-providers',
      comment: `providers may import only: ${PROVIDER_ALLOW.join(', ')} (never another provider)`,
      severity: 'error',
      from: { path: '^packages/providers/([^/]+)/' },
      to: {
        path: '^(packages|apps)/',
        pathNot: `^packages/(providers/$1|${alt([TOOLING, ...PROVIDER_ALLOW])})/`,
      },
    },
    {
      name: 'layer-web',
      comment: `apps/web may import only: ${WEB_ALLOW.join(', ')}`,
      severity: 'error',
      from: { path: '^apps/web/' },
      to: {
        path: '^(packages|apps)/',
        pathNot: `^(apps/web|packages/(${alt([TOOLING, ...WEB_ALLOW])}))/`,
      },
    },
    {
      name: 'tooling-not-at-runtime',
      comment: '@idp/tooling is build-time config; src/ code must not import it',
      severity: 'error',
      from: { path: '^(packages|apps)/.+/src/' },
      to: { path: `^packages/${TOOLING}/` },
    },
    {
      name: 'apps-are-separate',
      comment: 'an app never imports another app',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'only-through-index',
      comment: "import another package only through its src/index.ts (its package.json 'exports')",
      severity: 'error',
      from: { path: '^(packages/(?:providers/)?[^/]+)/' },
      to: {
        path: '^packages/(?:providers/)?[^/]+/',
        pathNot: ['^$1/', '^packages/(?:providers/)?[^/]+/src/index\\.ts$', '^packages/tooling/'],
      },
    },
    {
      name: 'pure-no-node-builtins',
      comment: `${PURE.join(', ')} are pure: no Node built-ins`,
      severity: 'error',
      from: { path: `^packages/(${alt(PURE)})/` },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'web-no-node-builtins',
      comment: 'apps/web runs in the browser: no Node built-ins in its source',
      severity: 'error',
      from: { path: '^apps/web/src/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'declared-dependencies-only',
      comment:
        "runtime code may import only dependencies declared in its own package's package.json",
      severity: 'error',
      from: { path: '^(packages|apps)/' },
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'no-dev-deps-in-runtime-code',
      comment: 'src code (except tests and src/testing/ helpers) may not import devDependencies',
      severity: 'error',
      from: { path: '^(packages|apps)/.+/src/', pathNot: '(\\.test\\.ts$|/src/testing/)' },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(node_modules|src/generated|coverage|dist|\\.turbo)/' },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      extensions: ['.ts', '.js', '.cjs', '.mjs', '.json'],
    },
  },
};
