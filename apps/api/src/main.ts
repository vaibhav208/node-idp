// Entry point: node src/main.ts (Node strips the types; no build step).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  apiEnv,
  appEnv,
  awsEnv,
  ConfigError,
  databaseEnv,
  deployEnv,
  githubAppEnv,
  githubOAuthEnv,
  isApiKey,
  isAppKey,
  isAwsKey,
  isGitHubAppKey,
  isDatabaseKey,
  isDeployKey,
  isGitHubOAuthKey,
  isSessionKey,
  isTelemetryKey,
  loadConfig,
  readEnvFile,
  sessionEnv,
  telemetryEnv,
} from '@idp/config';
import { createPrismaClient, databaseUrl } from '@idp/db';
import { createLogger, logFilePath } from '@idp/logger';
import { loadCatalog } from '@idp/pipeline-catalog';
import {
  createGitHubAppAuth,
  createGitHubOAuth,
  createGitHubRepositories,
} from '@idp/provider-github';
import { createTerraformRunner } from '@idp/provider-terraform';
import { startTelemetry } from '@idp/telemetry';
import packageJson from '../package.json' with { type: 'json' };
import { buildApp } from './app.ts';
import { createPrismaConfigStore } from './config/prisma-store.ts';
import {
  createBackupWriter,
  createRemoteDocument,
  createLogReader,
  createRollbackRunner,
  createRuntimeEnv,
  probeUrl,
  createScriptRunner,
} from './deletion/adapters.ts';
import { createPrismaDeletionStore } from './deletion/prisma-store.ts';
import { createDeletionService } from './deletion/service.ts';
import { createPrismaOperateStore } from './operate/prisma-store.ts';
import { createOperateService } from './operate/service.ts';
import { createApplyService } from './apply/service.ts';
import { createPrismaApplyStore } from './apply/prisma-store.ts';
import { createPrismaAppStore } from './apps/prisma-store.ts';
import { createBootstrapper } from './servers/bootstrap.ts';
import { createServerService } from './servers/service.ts';
import { createPrismaServerStore } from './servers/prisma-store.ts';
import { createPrismaDeployStore } from './deploy/prisma-store.ts';
import { createPrismaAuthStore } from './auth/prisma-store.ts';

const ENV_FILE = new URL('../../../.env', import.meta.url);
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** `{ file }` when LOG_DIR is set, so the log file is written next to stdout. */
const fileOption = (dir: string | undefined) => {
  const file = logFilePath(dir, 'api', REPO_ROOT);
  return file === undefined ? {} : { file };
};
const needed = (key: string): boolean =>
  isAppKey(key) ||
  isApiKey(key) ||
  isDatabaseKey(key) ||
  isGitHubOAuthKey(key) ||
  isSessionKey(key) ||
  isGitHubAppKey(key) ||
  isDeployKey(key) ||
  isAwsKey(key) ||
  isTelemetryKey(key);

function readConfig() {
  // Only the keys this process needs; exported shell variables win over .env.
  const fromShell = Object.fromEntries(Object.entries(process.env).filter(([key]) => needed(key)));
  return loadConfig(
    {
      app: appEnv,
      api: apiEnv,
      db: databaseEnv,
      oauth: githubOAuthEnv,
      session: sessionEnv,
      telemetry: telemetryEnv,
      ghApp: githubAppEnv,
      deploy: deployEnv,
      aws: awsEnv,
    },
    { ...readEnvFile(ENV_FILE, needed), ...fromShell },
  );
}

async function main(): Promise<void> {
  let config;
  try {
    config = readConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    createLogger({ name: 'api' }).fatal({ problems: error.problems }, 'invalid configuration');
    process.exit(1);
  }

  const logger = createLogger({
    name: 'api',
    level: config.app.LOG_LEVEL,
    ...fileOption(config.app.LOG_DIR),
  });
  const telemetry = startTelemetry({
    serviceName: 'api',
    environment: config.app.IDP_ENV,
    endpoint: config.telemetry.OTEL_EXPORTER_OTLP_ENDPOINT,
    exportIntervalMs: config.telemetry.OTEL_METRIC_EXPORT_INTERVAL_MS,
  });
  // App creation is on only when the GitHub App is configured (all three keys).
  const gh = config.ghApp;
  const ghKeys = [gh.GITHUB_APP_ID, gh.GITHUB_APP_INSTALLATION_ID, gh.GITHUB_APP_PRIVATE_KEY_FILE];
  if (ghKeys.some((value) => value !== undefined) && ghKeys.some((value) => value === undefined)) {
    logger.fatal(
      'GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID and GITHUB_APP_PRIVATE_KEY_FILE go together',
    );
    process.exit(1);
  }
  const prisma = createPrismaClient(databaseUrl(config.db));
  const [appId, installationId, keyFile] = ghKeys;
  let apps;
  if (appId !== undefined && installationId !== undefined && keyFile !== undefined) {
    let privateKey: string;
    try {
      privateKey = readFileSync(resolve(REPO_ROOT, keyFile), 'utf8');
    } catch {
      logger.fatal('cannot read the file named by GITHUB_APP_PRIVATE_KEY_FILE');
      process.exit(1);
    }
    apps = {
      host: createGitHubRepositories({
        org: config.oauth.GITHUB_ORG,
        auth: createGitHubAppAuth({ appId, installationId, privateKey }),
      }),
      store: createPrismaAppStore(prisma),
      org: config.oauth.GITHUB_ORG,
      maxZipBytes: gh.MAX_UPLOAD_MB * 1024 * 1024,
    };
  } else {
    logger.warn('GitHub App not configured: creating apps from uploads is disabled');
  }
  // Deploy settings need the module catalogue and where the workflows point.
  const { GITHUB_PLATFORM_REPO: platformRepo, MODULES_REF: modulesRef } = config.deploy;
  let deploy;
  if (platformRepo !== undefined && modulesRef !== undefined) {
    deploy = {
      store: createPrismaDeployStore(prisma),
      catalog: loadCatalog(resolve(REPO_ROOT, 'pipeline-modules')),
      platformRepo,
      modulesRef,
    };
  } else {
    logger.warn('GITHUB_PLATFORM_REPO or MODULES_REF not set: saving deploy settings is disabled');
  }
  // Server management needs the AWS account and region (the AWS keys themselves stay with tf.sh).
  const runner = createTerraformRunner({ repoRoot: REPO_ROOT, logger });
  let servers;
  // Apply and delete must not run on the same app at once; each asks the other.
  let deletion: { service: ReturnType<typeof createDeletionService> } | undefined;
  let apply: { service: ReturnType<typeof createApplyService> } | undefined;
  const { AWS_ACCOUNT_ID: awsAccountId, AWS_REGION: awsRegion } = config.aws;
  if (awsAccountId !== undefined && awsRegion !== undefined) {
    const store = createPrismaServerStore(prisma, { awsAccountId, region: awsRegion });
    const interrupted = await store.failInterrupted();
    if (interrupted > 0) logger.warn({ interrupted }, 'marked interrupted server work as failed');
    servers = {
      store,
      service: createServerService({
        store,
        runner,
        logger,
        bootstrap: createBootstrapper({ repoRoot: REPO_ROOT, logger }),
      }),
    };
    // Apply needs the repo host (GitHub App), the runner and where the modules live.
    if (apps && platformRepo !== undefined) {
      const prefix = config.app.IDP_NAME_PREFIX;
      apply = {
        service: createApplyService({
          blocked: (name) => deletion?.service.isDeleting(name) ?? false,
          store: createPrismaApplyStore(prisma),
          runner,
          host: apps.host,
          logger,
          region: awsRegion,
          artifactsBucket: `${prefix}-artifacts-${awsAccountId}-${awsRegion}`,
          documentPrefix: prefix.toUpperCase(),
          platformRepo,
        }),
      };
    }
  } else {
    logger.warn('AWS_ACCOUNT_ID or AWS_REGION not set: creating servers is disabled');
  }
  // Deleting an app needs the repo host, Terraform and the AWS scripts.
  if (apps && servers) {
    const scripts = createScriptRunner(REPO_ROOT);
    deletion = {
      service: createDeletionService({
        blocked: (name) => apply?.service.isApplying(name) ?? false,
        store: createPrismaDeletionStore(prisma),
        runner,
        host: apps.host,
        remote: createRemoteDocument(scripts),
        writeBackup: createBackupWriter(scripts),
        runtime: createRuntimeEnv(scripts),
        logger,
        retentionDays: config.aws.BACKUP_RETENTION_DAYS,
      }),
    };
  }
  const app = buildApp({
    logger,
    version: packageJson.version,
    meter: telemetry.meter,
    ...(apps ? { apps } : {}),
    ...(deploy ? { deploy } : {}),
    ...(servers ? { servers } : {}),
    ...(apps
      ? {
          config: {
            host: apps.host,
            store: createPrismaConfigStore(prisma),
            ...(servers ? { runtime: createRuntimeEnv(createScriptRunner(REPO_ROOT)) } : {}),
          },
        }
      : {}),
    ...(apply ? { apply } : {}),
    ...(servers
      ? {
          operate: {
            service: createOperateService({
              store: createPrismaOperateStore(prisma),
              rollback: createRollbackRunner(createScriptRunner(REPO_ROOT)),
              probe: probeUrl,
              logs: createLogReader(createScriptRunner(REPO_ROOT)),
              logger,
              busy: (name) =>
                (apply?.service.isApplying(name) ?? false) ||
                (deletion?.service.isDeleting(name) ?? false),
            }),
          },
        }
      : {}),
    ...(deletion ? { deletion } : {}),
    rateLimitPerMin: config.session.RATE_LIMIT_PER_MIN,
    trustProxy: config.session.TRUST_PROXY,
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    auth: {
      provider: createGitHubOAuth({
        clientId: config.oauth.GITHUB_OAUTH_CLIENT_ID,
        clientSecret: config.oauth.GITHUB_OAUTH_CLIENT_SECRET,
      }),
      store: createPrismaAuthStore(prisma),
      sessionSecret: config.session.SESSION_SECRET,
      sessionTtlHours: config.session.SESSION_TTL_HOURS,
      publicUrl: config.session.IDP_PUBLIC_URL,
      // The web app forwards /api/* to this API (Vite proxy now, Nginx in Phase 9).
      callbackUrl: `${config.session.IDP_PUBLIC_URL}/api/auth/github/callback`,
      org: config.oauth.GITHUB_ORG,
    },
  });
  app.addHook('onClose', async () => {
    await prisma.$disconnect();
    await telemetry.shutdown();
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      app.log.info({ signal }, 'shutting down');
      app.close().then(
        () => process.exit(0),
        (error: unknown) => {
          app.log.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
    });
  }

  await app.listen({ host: config.api.API_HOST, port: config.api.API_PORT });
}

await main();
