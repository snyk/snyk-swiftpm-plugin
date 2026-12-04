import { DepGraph, DepGraphBuilder } from '@snyk/dep-graph';
import { execute } from './subprocess';
import * as path from 'path';
import * as fs from 'fs';
import { SwiftError } from './errors';

// Flags with which the user chooses where SwiftPM writes its build state.
// `--build-path` is the deprecated alias of `--scratch-path`.
const SCRATCH_PATH_FLAGS = ['--scratch-path', '--build-path'];
const MAX_SWIFT_OUTPUT_IN_MESSAGE = 1000;

export type DepTreeNode = {
  identity?: string;
  name: string;
  url: string;
  version: string;
  path: string;
  dependencies: DepTreeNode[];
};

// Matches Swift Package Registry identity format: scope.package-name
// e.g. "apple.swift-argument-parser" → github.com/apple/swift-argument-parser
const REGISTRY_IDENTITY_RE =
  /^[a-zA-Z0-9][a-zA-Z0-9-]*\.[a-zA-Z0-9][a-zA-Z0-9-]*$/;

export function packageNameFromUrl(url: string): string {
  if (url.startsWith('https://') || url.startsWith('http://')) {
    return url
      .replace(/https:\/\//g, '')
      .replace(/http:\/\//g, '')
      .replace(/\.git$/g, '');
  }
  if (REGISTRY_IDENTITY_RE.test(url)) {
    const dotIndex = url.indexOf('.');
    return `github.com/${url.slice(0, dotIndex)}/${url.slice(dotIndex + 1)}`;
  }
  return url;
}

function traverseTree(
  rootNode: DepTreeNode,
  builder: DepGraphBuilder,
  rootNodeId?: string,
) {
  const childNodes = rootNode.dependencies;

  childNodes?.forEach((node) => {
    const { url, version } = node;
    const name = packageNameFromUrl(url);
    const parentName = rootNodeId || packageNameFromUrl(rootNode.url);

    const nodeId = `${name}@${version}`;
    const parentNodeId = `${parentName}@${rootNode.version}`;

    builder.addPkgNode({ name, version }, nodeId);
    builder.connectDep(rootNodeId || parentNodeId, nodeId);

    traverseTree(node, builder);
  });
}

function convertToGraph(rootNode: DepTreeNode): DepGraph {
  const { name, version } = rootNode;
  const depGraphBuilder = new DepGraphBuilder(
    { name: 'swift' },
    { name, version },
  );

  traverseTree(rootNode, depGraphBuilder, depGraphBuilder.rootNodeId);

  return depGraphBuilder.build();
}

function hasUserScratchPath(additionalArgs?: string[]): boolean {
  return (additionalArgs ?? []).some((arg) =>
    SCRATCH_PATH_FLAGS.some(
      (flag) => arg === flag || arg.startsWith(`${flag}=`),
    ),
  );
}

function pathExists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function removeBuildDir(buildDir: string): void {
  try {
    fs.rmSync(buildDir, { recursive: true, force: true });
  } catch {
    // Best effort: a failed cleanup must not fail or mask the scan result.
  }
}

// Keep the end of swift's output: that is where SwiftPM prints the error.
function swiftOutputForMessage(output: string): string {
  const trimmed = output.trim();
  if (trimmed.length <= MAX_SWIFT_OUTPUT_IN_MESSAGE) {
    return trimmed;
  }
  return `...${trimmed.slice(-MAX_SWIFT_OUTPUT_IN_MESSAGE)}`;
}

export async function computeDepGraph(
  root: string,
  targetFile: string,
  additionalArgs?: string[],
): Promise<DepGraph> {
  const args = ['package'];

  if (additionalArgs) {
    args.push(...additionalArgs);
  }
  args.push(
    ...[
      '--package-path',
      path.dirname(targetFile),
      'show-dependencies',
      '--format',
      'json',
    ],
  );

  // SwiftPM writes .build (git mirrors, checkouts, binary artifacts) into the
  // package directory. Remove it afterwards only if this run created it, and
  // leave everything alone when the user chose their own scratch path.
  const buildDir = path.resolve(root, path.dirname(targetFile), '.build');
  const cleanUpBuildDir =
    !hasUserScratchPath(additionalArgs) && !pathExists(buildDir);

  try {
    const result = await execute('swift', args, { cwd: root });
    const depTree: DepTreeNode = JSON.parse(result);
    return convertToGraph(depTree);
  } catch (err) {
    const errAsString = err as string;
    const message =
      typeof err === 'string' && err.trim()
        ? `Unable to generate dependency tree: ${swiftOutputForMessage(err)}`
        : 'Unable to generate dependency tree';
    throw new SwiftError(message, errAsString);
  } finally {
    if (cleanUpBuildDir) {
      removeBuildDir(buildDir);
    }
  }
}
