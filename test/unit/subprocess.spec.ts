import * as path from 'path';
import { execute } from '../../lib/subprocess';

const PRINT_ENV = path.join(__dirname, '..', 'fixtures', 'print-env.js');

describe('child process environment', () => {
  const originalEnv = process.env;

  afterEach(() => {
    process.env = originalEnv;
  });

  it("the child gets no SNYK_* variables and the user's HTTP_PROXY", async () => {
    process.env = {
      ...originalEnv,
      SNYK_TOKEN: 'test-token',
      // eslint-disable-next-line camelcase -- the lowercase name is what is under test
      snyk_lowercase: 'test-value',
      HTTP_PROXY: 'http://internal:1',
      SNYK_SYSTEM_HTTP_PROXY: 'http://corp:3128',
    };

    const child = JSON.parse(await execute('node', [PRINT_ENV]));

    expect(child.snykKeys).toEqual([]);
    expect(child.HTTP_PROXY).toBe('http://corp:3128');
  });
});

describe('failing child process', () => {
  const script =
    "process.stdout.write('partial output\\n');" +
    "process.stderr.write('error: No space left on device\\n');" +
    'process.exit(1);';

  it('rejects with stdout only by default', async () => {
    await expect(execute('node', ['-e', script])).rejects.toBe(
      'partial output\n',
    );
  });

  it('rejects with stdout and stderr when asked to', async () => {
    await expect(
      execute('node', ['-e', script], { rejectWithAllOutput: true }),
    ).rejects.toBe('partial output\nerror: No space left on device');
  });
});
