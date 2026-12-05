import {
  computeDepGraph,
  packageNameFromUrl,
} from '../../lib/compute-depgraph';
import { execute } from '../../lib/subprocess';
import {
  dependencies,
  dependenciesWithMixedSources,
  dependenciesWithRegistryIdentity,
} from '../fixtures/dependencies';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { SwiftError } from '../../lib/errors';

jest.setTimeout(100000);
jest.mock('../../lib/subprocess');
jest.mock('fs');

const mockedExecute = jest.mocked(execute);
const mockedFs = jest.mocked(fs);
mockedExecute.mockResolvedValue(JSON.stringify(dependencies));
const SWIFT_DEFAULT_PARAMETERS_COUNT = 6;

describe('packageNameFromUrl', () => {
  it('strips https scheme and .git suffix from SCM URLs', () => {
    expect(packageNameFromUrl('https://github.com/apple/swift-nio.git')).toBe(
      'github.com/apple/swift-nio',
    );
  });

  it('strips http scheme and .git suffix', () => {
    expect(packageNameFromUrl('http://github.com/apple/swift-nio.git')).toBe(
      'github.com/apple/swift-nio',
    );
  });

  it('only strips .git at end of string, not mid-URL occurrences', () => {
    expect(packageNameFromUrl('https://github.com/user/digit-tool.git')).toBe(
      'github.com/user/digit-tool',
    );
  });

  it('converts scope.package-name registry identity to github.com path', () => {
    expect(packageNameFromUrl('apple.swift-argument-parser')).toBe(
      'github.com/apple/swift-argument-parser',
    );
  });

  it('returns single-component identities (no dot) unchanged', () => {
    expect(packageNameFromUrl('swift-nio')).toBe('swift-nio');
  });

  it('returns multi-dot strings unchanged (not valid Swift registry format)', () => {
    expect(packageNameFromUrl('com.apple.swift-nio')).toBe(
      'com.apple.swift-nio',
    );
  });

  it('returns ssh:// URLs unchanged (pre-existing limitation)', () => {
    expect(packageNameFromUrl('ssh://git@github.com/apple/swift-nio.git')).toBe(
      'ssh://git@github.com/apple/swift-nio.git',
    );
  });

  it('returns git@ URLs unchanged (pre-existing limitation)', () => {
    expect(packageNameFromUrl('git@github.com:apple/swift-nio.git')).toBe(
      'git@github.com:apple/swift-nio.git',
    );
  });

  it('returns local paths unchanged', () => {
    expect(packageNameFromUrl('/Users/user/my-package')).toBe(
      '/Users/user/my-package',
    );
  });
});

describe('compute-depgraph', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  it('should successfully create snyk dep graph from swift-pm dep tree', async () => {
    const targetFile = path.join(__dirname, '../fixtures/Package.swift');
    const result = await computeDepGraph(
      path.join(__dirname, '../fixtures'),
      targetFile,
    );

    expect(result).toMatchSnapshot();
  });

  it('should convert registry identity URLs (scope.package-name) to github.com paths', async () => {
    mockedExecute.mockResolvedValueOnce(
      JSON.stringify(dependenciesWithRegistryIdentity),
    );
    const targetFile = path.join(__dirname, '../fixtures/Package.swift');
    const result = await computeDepGraph(
      path.join(__dirname, '../fixtures'),
      targetFile,
    );
    expect(result).toMatchSnapshot();
  });

  it('should handle trees mixing https URLs and registry identities', async () => {
    mockedExecute.mockResolvedValueOnce(
      JSON.stringify(dependenciesWithMixedSources),
    );
    const targetFile = path.join(__dirname, '../fixtures/Package.swift');
    const result = await computeDepGraph(
      path.join(__dirname, '../fixtures'),
      targetFile,
    );
    expect(result).toMatchSnapshot();
  });

  it('should add additional parameters (one) to swiftpm cli', async () => {
    const additionalArguments = ['firstParam'];

    const targetFile = path.join(__dirname, '../fixtures/Package.swift');
    await computeDepGraph(
      path.join(__dirname, '../fixtures'),
      targetFile,
      additionalArguments,
    );

    const swiftArguments: string[] = mockedExecute.mock.calls[0][1];
    expect(swiftArguments[1]).toEqual(additionalArguments[0]);
  });

  it('should add additional parameters (many) to swiftpm cli', async () => {
    const additionalArguments = ['firstParam', 'secondParam', 'thirdParam'];

    const targetFile = path.join(__dirname, '../fixtures/Package.swift');
    await computeDepGraph(
      path.join(__dirname, '../fixtures'),
      targetFile,
      additionalArguments,
    );

    expect(mockedExecute).toHaveBeenCalledWith(
      'swift',
      [
        'package',
        'firstParam',
        'secondParam',
        'thirdParam',
        '--package-path',
        expect.any(String),
        'show-dependencies',
        '--format',
        'json',
      ],
      { cwd: expect.any(String), rejectWithAllOutput: true },
    );
  });

  it('should add additional parameters (none) to swiftpm cli', async () => {
    const additionalArguments = undefined;

    const targetFile = path.join(__dirname, '../fixtures/Package.swift');
    await computeDepGraph(
      path.join(__dirname, '../fixtures'),
      targetFile,
      additionalArguments,
    );

    const swiftArguments = mockedExecute.mock.calls[0][1];
    expect(swiftArguments.length).toEqual(SWIFT_DEFAULT_PARAMETERS_COUNT);
  });
});

const ON = { buildCleanupEnabled: true };
const OFF = { buildCleanupEnabled: false };

describe('temporary scratch path', () => {
  const root = path.join(__dirname, '../fixtures');
  const targetFile = 'Package.swift';
  const scratchDir = path.join(os.tmpdir(), 'snyk-swiftpm-abc123');

  function swiftArgs(): string[] {
    return mockedExecute.mock.calls[0][1];
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockedFs.mkdtempSync.mockReset();
    mockedFs.mkdtempSync.mockReturnValue(scratchDir);
  });

  afterAll(() => {
    mockedFs.mkdtempSync.mockReset();
  });

  describe('enabled (the default)', () => {
    it.each([[undefined], [{}], [ON]])(
      'resolves into a temporary scratch path and removes it (options %j)',
      async (options) => {
        await computeDepGraph(root, targetFile, undefined, options);

        expect(mockedFs.mkdtempSync).toHaveBeenCalledWith(
          path.join(os.tmpdir(), 'snyk-swiftpm-'),
        );
        expect(swiftArgs()).toEqual([
          'package',
          '--package-path',
          '.',
          '--build-path',
          scratchDir,
          'show-dependencies',
          '--format',
          'json',
        ]);
        expect(mockedFs.rmSync).toHaveBeenCalledTimes(1);
        expect(mockedFs.rmSync).toHaveBeenCalledWith(scratchDir, {
          recursive: true,
          force: true,
          maxRetries: 3,
        });
      },
    );

    it('never removes anything in the package folder', async () => {
      await computeDepGraph(
        root,
        path.join('sub', 'pkg', 'Package.swift'),
        undefined,
        ON,
      );

      for (const [removed] of mockedFs.rmSync.mock.calls) {
        expect(String(removed).startsWith(root)).toBe(false);
      }
    });

    it('removes the scratch path when swift fails', async () => {
      mockedExecute.mockRejectedValueOnce('error: something went wrong');

      await expect(
        computeDepGraph(root, targetFile, undefined, ON),
      ).rejects.toThrow(SwiftError);

      expect(mockedFs.rmSync).toHaveBeenCalledWith(scratchDir, {
        recursive: true,
        force: true,
        maxRetries: 3,
      });
    });

    it('runs swift as before if the scratch path cannot be created', async () => {
      mockedFs.mkdtempSync.mockImplementation(() => {
        throw new Error('ENOSPC');
      });

      await computeDepGraph(root, targetFile, undefined, ON);

      expect(swiftArgs()).not.toContain('--build-path');
      expect(mockedFs.rmSync).not.toHaveBeenCalled();
    });

    it.each([
      [['--scratch-path', '/tmp/scratch']],
      [['--scratch-path=/tmp/scratch']],
      [['--build-path', '/tmp/scratch']],
      [['--build-path=/tmp/scratch']],
    ])(
      'uses the scratch path the user passes in %j',
      async (additionalArgs) => {
        await computeDepGraph(root, targetFile, additionalArgs, ON);

        expect(mockedFs.mkdtempSync).not.toHaveBeenCalled();
        expect(swiftArgs()).toEqual([
          'package',
          ...additionalArgs,
          '--package-path',
          '.',
          'show-dependencies',
          '--format',
          'json',
        ]);
        expect(mockedFs.rmSync).not.toHaveBeenCalled();
      },
    );
  });

  describe('opted out (buildCleanupEnabled: false)', () => {
    it('runs swift exactly as before', async () => {
      await computeDepGraph(root, targetFile, undefined, OFF);

      expect(mockedFs.mkdtempSync).not.toHaveBeenCalled();
      expect(mockedExecute).toHaveBeenCalledWith(
        'swift',
        [
          'package',
          '--package-path',
          '.',
          'show-dependencies',
          '--format',
          'json',
        ],
        { cwd: root },
      );
      expect(mockedFs.rmSync).not.toHaveBeenCalled();
    });

    it('removes nothing when swift fails', async () => {
      mockedExecute.mockRejectedValueOnce('error: something went wrong');

      await expect(
        computeDepGraph(root, targetFile, undefined, OFF),
      ).rejects.toThrow(SwiftError);

      expect(mockedFs.rmSync).not.toHaveBeenCalled();
    });
  });
});

describe('swift error output', () => {
  const root = path.join(__dirname, '../fixtures');
  const swiftOutput =
    'Fetching https://github.com/apple/swift-nio.git\n' +
    'error: No space left on device\n';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('keeps the generic message when opted out', async () => {
    mockedExecute.mockRejectedValueOnce(swiftOutput);

    const err = await computeDepGraph(
      root,
      'Package.swift',
      undefined,
      OFF,
    ).catch((e) => e);

    expect(err).toBeInstanceOf(SwiftError);
    expect(err.message).toBe('Unable to generate dependency tree');
    expect(err.stack).toBe(swiftOutput);
  });

  it("includes swift's output in the error message by default", async () => {
    mockedExecute.mockRejectedValueOnce(swiftOutput);

    const err = await computeDepGraph(root, 'Package.swift').catch((e) => e);

    expect(err).toBeInstanceOf(SwiftError);
    expect(err.message).toBe(
      'Unable to generate dependency tree: ' +
        'Fetching https://github.com/apple/swift-nio.git\n' +
        'error: No space left on device',
    );
    expect(mockedExecute).toHaveBeenCalledWith('swift', expect.any(Array), {
      cwd: root,
      rejectWithAllOutput: true,
    });
  });

  it('redacts credentials in dependency URLs', async () => {
    mockedExecute.mockRejectedValueOnce(
      'error: Failed to clone repository ' +
        'https://someuser:s3cr3t-token@github.com/org/private.git',
    );

    const err = await computeDepGraph(
      root,
      'Package.swift',
      undefined,
      ON,
    ).catch((e) => e);

    expect(err.message).toBe(
      'Unable to generate dependency tree: error: Failed to clone repository ' +
        'https://***@github.com/org/private.git',
    );
    expect(err.message).not.toContain('s3cr3t-token');
    expect(err.stack).not.toContain('s3cr3t-token');
  });

  it('redacts a password containing an unencoded @ in full', async () => {
    mockedExecute.mockRejectedValueOnce(
      'error: Failed to clone repository ' +
        'https://someuser:p@ss@word@github.com/org/private.git\n' +
        "fatal: could not read from 'ssh://git:tok@en@host.example/repo'",
    );

    const err = await computeDepGraph(root, 'Package.swift').catch((e) => e);

    expect(err.message).toBe(
      'Unable to generate dependency tree: error: Failed to clone repository ' +
        'https://***@github.com/org/private.git\n' +
        "fatal: could not read from 'ssh://***@host.example/repo'",
    );
    for (const secret of ['p@ss', 'ss@word', 'word@', 'tok@en']) {
      expect(err.message).not.toContain(secret);
      expect(err.stack).not.toContain(secret);
    }
  });

  it('leaves URLs without credentials alone', async () => {
    mockedExecute.mockRejectedValueOnce(
      'error: Failed to clone https://github.com/org/repo.git (user@example.com)',
    );

    const err = await computeDepGraph(root, 'Package.swift').catch((e) => e);

    expect(err.message).toBe(
      'Unable to generate dependency tree: ' +
        'error: Failed to clone https://github.com/org/repo.git (user@example.com)',
    );
  });

  it('keeps only the end of long swift output, from a line start', async () => {
    const output = 'x'.repeat(5000) + '\nerror: No space left on device';
    mockedExecute.mockRejectedValueOnce(output);

    const err = await computeDepGraph(
      root,
      'Package.swift',
      undefined,
      ON,
    ).catch((e) => e);

    expect(err.message).toBe(
      'Unable to generate dependency tree: ...error: No space left on device',
    );
    expect(err.stack).toBe(output);
  });
});
