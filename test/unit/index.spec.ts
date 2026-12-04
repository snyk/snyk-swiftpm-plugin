import { inspect } from '../../lib';
import { lookpath } from 'lookpath';
import { computeDepGraph } from '../../lib/compute-depgraph';
import { DepGraphBuilder } from '@snyk/dep-graph';

jest.mock('../../lib/compute-depgraph');
jest.mock('lookpath');
jest.mock('fs');

const depGraph = new DepGraphBuilder(
  { name: 'swift' },
  { name: 'packageName', version: '1.0' },
).build();

describe('inspect', () => {
  it('should return depgraph', async () => {
    const mockedLookpath = jest.mocked(lookpath);
    const mockedComputeDepGraph = jest.mocked(computeDepGraph);
    mockedLookpath.mockResolvedValue('swifty');
    mockedComputeDepGraph.mockResolvedValueOnce(depGraph);

    const result = await inspect(
      `${__dirname}/../fixtures/`,
      'Package.swift',
      {},
    );
    expect(result).toMatchSnapshot();
  });

  it.each([
    [{}, true],
    [{ swiftCleanupBuildDir: undefined }, true],
    [{ swiftCleanupBuildDir: true }, true],
    [{ swiftCleanupBuildDir: 'true' }, true],
    [{ swiftCleanupBuildDir: false }, false],
    [{ swiftCleanupBuildDir: 'false' }, false],
  ])(
    'passes swiftCleanupBuildDir %j to computeDepGraph',
    async (options, buildCleanupEnabled) => {
      jest.mocked(lookpath).mockResolvedValue('swifty');
      const mockedComputeDepGraph = jest.mocked(computeDepGraph);
      mockedComputeDepGraph.mockResolvedValueOnce(depGraph);

      await inspect(`${__dirname}/../fixtures/`, 'Package.swift', options);

      expect(mockedComputeDepGraph).toHaveBeenLastCalledWith(
        expect.any(String),
        'Package.swift',
        undefined,
        { buildCleanupEnabled },
      );
    },
  );

  it('should reject invalid manifest', async () => {
    const mockedLookpath = jest.mocked(lookpath);
    const mockedComputeDepGraph = jest.mocked(computeDepGraph);
    mockedLookpath.mockResolvedValue('swifty');
    mockedComputeDepGraph.mockResolvedValueOnce(depGraph);
    await expect(() =>
      inspect(`${__dirname}/../fixtures/`, 'manifest.swift', {}),
    ).rejects.toThrowError(
      'manifest.swift is not supported by Swift Package Manager. Please provide with path to Package.swift',
    );
  });

  it('should check for swift binary', async () => {
    const mockedLookpath = jest.mocked(lookpath);
    mockedLookpath.mockResolvedValue(undefined);
    await expect(() =>
      inspect(`${__dirname}/../fixtures/`, 'Package.swift', {}),
    ).rejects.toThrowError(
      'The "swift" command is not available on your system. To scan your dependencies in the CLI, you must ensure you have first installed the relevant package manager.',
    );
  });
});
