import { spawn, SpawnOptions } from 'child_process';
import { cleanSnykEnv } from '@snyk/cli-interface';

interface ProcessOptions {
  cwd?: string;
  env?: { [name: string]: string };
  // On failure, reject with stdout and stderr together instead of whichever
  // is not empty first.
  rejectWithAllOutput?: boolean;
}

function makeSpawnOptions(options?: ProcessOptions) {
  const spawnOptions: SpawnOptions = {
    shell: false,
    env: { ...process.env },
  };
  if (options?.cwd) {
    spawnOptions.cwd = options.cwd;
  }

  if (options?.env) {
    spawnOptions.env = { ...spawnOptions.env, ...options.env };
  } else {
    spawnOptions.env = { ...spawnOptions.env };
  }

  // Before spawning an external process, we check if we need to
  // restore the system proxy configuration, which overrides the CLI internal proxy configuration.
  if (process.env.SNYK_SYSTEM_HTTP_PROXY !== undefined) {
    spawnOptions.env.HTTP_PROXY = process.env.SNYK_SYSTEM_HTTP_PROXY;
  }
  if (process.env.SNYK_SYSTEM_HTTPS_PROXY !== undefined) {
    spawnOptions.env.HTTPS_PROXY = process.env.SNYK_SYSTEM_HTTPS_PROXY;
  }
  if (process.env.SNYK_SYSTEM_NO_PROXY !== undefined) {
    spawnOptions.env.NO_PROXY = process.env.SNYK_SYSTEM_NO_PROXY;
  }

  spawnOptions.env = cleanSnykEnv(spawnOptions.env, process.env);

  return spawnOptions;
}

export function execute(
  command: string,
  args: string[],
  options?: ProcessOptions,
): Promise<string> {
  const spawnOptions = makeSpawnOptions(options);
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';

    const proc = spawn(command, args, spawnOptions);
    proc.stdout?.on('data', (data) => {
      stdout = stdout + data;
    });
    proc.stderr?.on('data', (data) => {
      stderr = stderr + data;
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        if (options?.rejectWithAllOutput) {
          // Keep stderr even when stdout is not empty: that is where swift
          // reports why it failed (for example "No space left on device").
          return reject(
            [stdout, stderr]
              .map((out) => out.trim())
              .filter(Boolean)
              .join('\n'),
          );
        }
        return reject(stdout || stderr);
      }
      resolve(stdout || stderr);
    });
  });
}
