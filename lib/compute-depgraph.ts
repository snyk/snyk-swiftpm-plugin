import { DepGraph, DepGraphBuilder } from '@snyk/dep-graph';
import { execute } from './subprocess';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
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

// A fresh directory for SwiftPM's build state (git mirrors, checkouts,
// binary artifacts), so nothing is written to .build in the package folder.
// Returns undefined if it cannot be created; swift then runs as before.
function makeScratchDir(): string | undefined {
  try {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'snyk-swiftpm-'));
  } catch {
    return undefined;
  }
}

function removeScratchDir(scratchDir: string): void {
  try {
    // Retries help on Windows, where antivirus can briefly hold files.
    fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Best effort: a failed cleanup must not fail or mask the scan result.
  }
}

// Swift echoes dependency URLs verbatim, including any user:token@ part.
// Redact everything between :// and the last @ before the host, so a
// password with an unencoded @ is hidden in full.
export function redactUrlCredentials(output: string): string {
  return output.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi, '$1***@');
}

// Keep the end of swift's output: that is where SwiftPM prints the error.
// Start the excerpt at a line boundary where there is one.
function swiftOutputForMessage(output: string): string {
  const trimmed = output.trim();
  if (trimmed.length <= MAX_SWIFT_OUTPUT_IN_MESSAGE) {
    return trimmed;
  }
  const tail = trimmed.slice(-MAX_SWIFT_OUTPUT_IN_MESSAGE);
  const newline = tail.indexOf('\n');
  return `...${newline >= 0 ? tail.slice(newline + 1) : tail}`;
}

export interface ComputeDepGraphOptions {
  // Resolve into a temporary build path that is removed afterwards, and
  // put swift's output in the error message. On by default.
  buildCleanupEnabled?: boolean;
}

export async function computeDepGraph(
  root: string,
  targetFile: string,
  additionalArgs?: string[],
  options: ComputeDepGraphOptions = {},
): Promise<DepGraph> {
  const { buildCleanupEnabled = true } = options;
  const args = ['package'];

  if (additionalArgs) {
    args.push(...additionalArgs);
  }
  args.push('--package-path', path.dirname(targetFile));

  // Without a scratch path SwiftPM writes .build into the package folder.
  // Point it at a temporary directory instead, unless the user chose their own.
  const scratchDir =
    buildCleanupEnabled && !hasUserScratchPath(additionalArgs)
      ? makeScratchDir()
      : undefined;
  if (scratchDir) {
    // --build-path, not --scratch-path: the latter only exists from
    // SwiftPM 5.7, while --build-path is accepted by every version.
    args.push('--build-path', scratchDir);
  }
  args.push('show-dependencies', '--format', 'json');

  try {
    const result = await execute('swift', args, {
      cwd: root,
      ...(buildCleanupEnabled && { rejectWithAllOutput: true }),
    });
    const depTree: DepTreeNode = JSON.parse(result);
    return convertToGraph(depTree);
  } catch (err) {
    if (buildCleanupEnabled && typeof err === 'string' && err.trim()) {
      const output = redactUrlCredentials(err);
      throw new SwiftError(
        `Unable to generate dependency tree: ${swiftOutputForMessage(output)}`,
        output,
      );
    }
    const errAsString = err as string;
    throw new SwiftError('Unable to generate dependency tree', errAsString);
  } finally {
    if (scratchDir) {
      removeScratchDir(scratchDir);
    }
  }
}
