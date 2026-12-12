# @idp/logger

pino JSON logs to stdout (collected by Alloy into Loki from M1.7). Depends on no other `@idp` package.

```ts
import { createLogger, withLogContext } from '@idp/logger';

const log = createLogger({ name: 'api', level: config.app.LOG_LEVEL });
withLogContext({ requestId }, () => {
  log.info({ app: 'demo' }, 'deploy started'); // includes requestId
});
```

- Each line has `service`, a string `level`, ISO `time`, and the fields of the current `withLogContext` (nested contexts merge; the context follows async work).
- **Redaction:** secret-looking fields (`password`, `token`, `authorization`, `cookie`, `secretAccessKey`, `AWS_SECRET_ACCESS_KEY`, `POSTGRES_PASSWORD`, ...) are replaced with `[redacted]` at the top level and one level down, plus request `authorization`/`cookie` headers. Add more with `createLogger({ redact: [...] })`. See `REDACT_PATHS`.
- Never log whole config objects or `process.env`.
