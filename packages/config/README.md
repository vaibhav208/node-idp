# @idp/config

Configuration from the environment and `.env`, validated with Zod. Depends on no other `@idp` package.

```ts
import { appEnv, databaseEnv, isDatabaseKey, loadConfig, readEnvFile } from '@idp/config';

// Read only the keys this process needs; shell variables win over .env.
const source = { ...readEnvFile('.env', isDatabaseKey), ...process.env };
const config = loadConfig({ app: appEnv, db: databaseEnv }, source);
config.db.POSTGRES_PORT; // number
```

- **`readEnvFile(path, include?)`**: parses `.env` with the same rules as `scripts/lib/common.sh` and `terraform/config.tf` (`export`, quotes, CRLF, comments; last occurrence wins). A missing file gives `{}`.
- **`loadConfig(sections, source = process.env)`**: empty values count as unset. On failure it throws `ConfigError` listing **every** problem as `KEY: message`; messages are built from the problem type only and never contain values.
- **Sections:** `appEnv` (`IDP_ENV`, `LOG_LEVEL`, `IDP_NAME_PREFIX`) and `databaseEnv` (`POSTGRES_*`). Later milestones add their own sections here.
