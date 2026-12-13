import { appListResponse, createAppQuery, createAppResponse } from '@idp/contracts';
import type { RepositoryHost } from '@idp/domain';
import { RepositoryHostError } from '@idp/domain';
import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ZodTypeProvider } from '../zod.ts';
import type { AppStore } from './store.ts';
import { extractApp, UploadError } from '../uploads/zip.ts';

export interface AppRoutesOptions {
  readonly host: RepositoryHost;
  readonly store: AppStore;
  /** The GitHub org that owns the repos (only used in the stored record). */
  readonly org: string;
  /** Largest accepted ZIP (compressed). */
  readonly maxZipBytes: number;
  readonly requireDeveloper: preHandlerAsyncHookHandler;
  readonly requireViewer: preHandlerAsyncHookHandler;
}

/** `POST /apps`: ZIP in, new GitHub repo with the code out. */
export function createAppRoutes(options: AppRoutesOptions) {
  return function plugin(
    app: FastifyInstance,
    _opts: unknown,
    done: (error?: Error) => void,
  ): void {
    // Raw bytes only for this route; the limit is checked while the body streams in.
    app.addContentTypeParser(
      'application/zip',
      { parseAs: 'buffer', bodyLimit: options.maxZipBytes },
      (_request, body, finish) => {
        finish(null, body);
      },
    );
    const api = app.withTypeProvider<ZodTypeProvider>();

    api.get(
      '/apps',
      { schema: { response: { 200: appListResponse } }, preHandler: options.requireViewer },
      async () => ({
        apps: (await options.store.list()).map((a) => ({
          name: a.name,
          repositoryUrl: `https://github.com/${a.githubOwner}/${a.githubRepo}`,
          createdAt: a.createdAt.toISOString(),
          environments: [...a.environments],
          url: a.url,
        })),
      }),
    );

    api.post(
      '/apps',
      {
        schema: { querystring: createAppQuery, response: { 201: createAppResponse } },
        preHandler: options.requireDeveloper,
      },
      async (request, reply) => {
        const user = request.user;
        if (!user) throw new Error('route is missing a requireRole preHandler');
        const { name } = request.query;
        if (!Buffer.isBuffer(request.body)) {
          throw new HttpError(
            415,
            'UNSUPPORTED_MEDIA_TYPE',
            'Send the app as a ZIP (Content-Type: application/zip)',
          );
        }

        let extracted;
        try {
          extracted = extractApp(request.body);
        } catch (error) {
          if (error instanceof UploadError) throw new HttpError(400, 'BAD_REQUEST', error.message);
          throw error;
        }
        if (await options.store.exists(name))
          throw new HttpError(409, 'CONFLICT', 'An app with this name already exists');

        let repo;
        try {
          repo = await options.host.createRepository({ name, description: `IDP app ${name}` });
        } catch (error) {
          if (error instanceof RepositoryHostError && error.reason === 'already_exists') {
            throw new HttpError(409, 'CONFLICT', 'A repository with this name already exists');
          }
          throw error;
        }
        // From here on the repo exists; if a step fails it is left in place (logged) for a retry or manual cleanup.
        try {
          await options.host.commitFiles({
            repo: repo.name,
            branch: repo.defaultBranch,
            message: 'Initial commit from the IDP upload',
            files: extracted.files,
          });
          await options.host.configureOidc(repo.name);
        } catch (error) {
          request.log.error(
            { repository: repo.fullName, err: error },
            'repository created but not finished',
          );
          throw error;
        }
        const stored = await options.store.create({
          actorId: user.id,
          name,
          correlationId: request.id,
          repository: {
            id: repo.id,
            owner: options.org,
            ownerId: repo.ownerId,
            name: repo.name,
            defaultBranch: repo.defaultBranch,
          },
        });
        if (stored === 'exists')
          throw new HttpError(409, 'CONFLICT', 'An app with this name already exists');

        request.log.info(
          { app: name, repository: repo.fullName, files: extracted.files.size },
          'app created',
        );
        return reply.code(201).send({
          id: stored.id,
          name,
          repositoryUrl: repo.htmlUrl,
          fileCount: extracted.files.size,
          skipped: [...extracted.skipped],
        });
      },
    );
    done();
  };
}
