import { createLogger } from '@idp/logger';
import { describe, expect, it } from 'vitest';
import { createBootstrapper } from './bootstrap.ts';

const logger = createLogger({ name: 'api', level: 'silent' });

describe('createBootstrapper', () => {
  it('retries until the SSM agent is online, passing only fixed arguments', async () => {
    const calls: (readonly string[])[] = [];
    const bootstrap = createBootstrapper({
      repoRoot: '/x',
      logger,
      pauseMs: 0,
      run: (args) => {
        calls.push(args);
        return calls.length < 3 ? Promise.reject(new Error('offline')) : Promise.resolve();
      },
    });
    await bootstrap('web-1');
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual([
      '-s',
      'web-1',
      '-d',
      'BootstrapHost',
      '-p',
      'NodeMajor=24',
      '-w',
      '720',
    ]);
  });

  it('gives up after the attempts and keeps the last error', async () => {
    const bootstrap = createBootstrapper({
      repoRoot: '/x',
      logger,
      pauseMs: 0,
      attempts: 2,
      run: () => Promise.reject(new Error('still offline')),
    });
    await expect(bootstrap('web-1')).rejects.toThrow('still offline');
  });

  it('refuses names that are not plain server names, before running anything', async () => {
    let ran = false;
    const bootstrap = createBootstrapper({
      repoRoot: '/x',
      logger,
      run: () => {
        ran = true;
        return Promise.resolve();
      },
    });
    await expect(bootstrap('web-1; rm -rf /')).rejects.toThrow('invalid server name');
    expect(ran).toBe(false);
  });
});
