/**
 * Isolated Docker Sandbox Execution Service
 * Runs generated test files strictly inside ephemeral, locked-down Docker containers.
 * Critical Security Guarantees:
 * - Never executes AI-generated code or tests directly in the Express process or on the host OS.
 * - Never exposes backend environment variables (GEMINI_API_KEY, JWT_SECRET, MONGODB_URI) or Docker socket.
 * - Uses child_process.execFile('docker', args) with zero shell interpolation.
 * - If Docker Engine is unavailable or stopped, execution fails cleanly with 503 SANDBOX_UNAVAILABLE.
 */
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const AppError = require('../../utils/AppError');
const { assertSafeWorkspacePath } = require('../../utils/pathSecurity');

const execFileAsync = promisify(execFile);

const DEFAULT_SANDBOX_IMAGE = 'node:20-alpine';
const ALLOWED_IMAGE_REGEX = /^[a-z0-9][a-z0-9._/-]*:[a-zA-Z0-9._-]+$/;
const ALLOWED_TEST_EXT_REGEX = /\.(js|mjs|cjs)$/i;
const MAX_OUTPUT_CHARS = 8000;
const DEFAULT_SANDBOX_TIMEOUT_MS = 20000;

/**
 * Truncate captured container stdout/stderr safely so oversized logs never bloat MongoDB.
 *
 * @param {string} text - Raw output stream string.
 * @returns {string} Bounded output string.
 */
const capStreamOutput = (text) => {
  const value = String(text || '');
  if (value.length <= MAX_OUTPUT_CHARS) {
    return value;
  }
  return `${value.slice(0, MAX_OUTPUT_CHARS)}\n[... output truncated ...]`;
};

/**
 * Validate the configured Docker sandbox image identifier.
 *
 * @param {string} image - Container image tag (e.g., "node:20-alpine").
 * @returns {string} Validated image string.
 */
const validateSandboxImage = (image) => {
  const candidate = String(image || DEFAULT_SANDBOX_IMAGE).trim();
  if (!ALLOWED_IMAGE_REGEX.test(candidate)) {
    throw new AppError(
      'Invalid Docker sandbox image name.',
      400,
      'INVALID_SANDBOX_CONFIG'
    );
  }
  return candidate;
};

/**
 * Build hardened Docker CLI arguments for executing allowlisted test files inside an
 * unprivileged, network-disabled, resource-capped container.
 *
 * @param {object} params
 * @param {string} params.containerName - Unique ephemeral container identifier.
 * @param {string} params.workDir - Absolute temporary workspace folder path.
 * @param {string[]} params.testFilePaths - Safe project-relative test file paths.
 * @param {string} [params.image] - Validated sandbox image tag.
 * @returns {string[]} Argument array passed to execFile('docker', args).
 */
const buildDockerRunArgs = ({
  containerName,
  workDir,
  testFilePaths,
  image = DEFAULT_SANDBOX_IMAGE,
}) => {
  const validatedImage = validateSandboxImage(image);

  if (!Array.isArray(testFilePaths) || testFilePaths.length === 0) {
    throw new AppError(
      'At least one valid test file path is required for sandbox execution.',
      400,
      'VALIDATION_ERROR'
    );
  }

  const safeTests = testFilePaths.map((filePath) => {
    const { normalizedPath } = assertSafeWorkspacePath(filePath);
    if (!ALLOWED_TEST_EXT_REGEX.test(normalizedPath)) {
      throw new AppError(
        `Sandbox runner only supports .js/.mjs/.cjs test files ("${normalizedPath}").`,
        400,
        'UNSUPPORTED_TEST_FILE'
      );
    }
    return normalizedPath;
  });

  return [
    'run',
    '--rm',
    '--name',
    containerName,
    '--network',
    'none',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--user',
    '1000:1000',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m',
    '--cpus',
    '0.5',
    '--memory',
    '256m',
    '--pids-limit',
    '64',
    '--workdir',
    '/workspace',
    '-v',
    `${workDir}:/workspace:ro`,
    '--env',
    'NODE_ENV=test',
    validatedImage,
    'node',
    '--test',
    ...safeTests,
  ];
};

/**
 * Probe whether Docker Engine is installed and reachable without spawning a shell.
 * Used by GET /api/agents/testing/sandbox-status and before executing tests.
 *
 * @returns {Promise<{ available: boolean, serverVersion: string|null, image: string, reason: string|null }>}
 */
const checkDockerSandboxAvailability = async () => {
  try {
    const { stdout } = await execFileAsync(
      'docker',
      ['info', '--format', '{{.ServerVersion}}'],
      {
        timeout: 4000,
        env: { PATH: process.env.PATH || '' },
      }
    );

    const serverVersion = String(stdout || '').trim() || 'unknown';
    return {
      available: true,
      serverVersion,
      image: DEFAULT_SANDBOX_IMAGE,
      reason: null,
    };
  } catch (error) {
    const rawMsg = error?.message || '';
    const reason =
      error?.code === 'ENOENT'
        ? 'Docker CLI is not installed on this host machine.'
        : rawMsg.includes('daemon') || rawMsg.includes('pipe') || rawMsg.includes('connect')
          ? 'Docker Engine daemon is not running or unreachable.'
          : 'Isolated Docker sandbox runtime is unavailable on this host.';

    return {
      available: false,
      serverVersion: null,
      image: DEFAULT_SANDBOX_IMAGE,
      reason,
    };
  }
};

/**
 * Copy validated project workspace files into a fresh temporary directory strictly bounded
 * inside OS temp space, ensuring path resolution never escapes tempRoot.
 *
 * @param {Array<{ filePath: string, content: string }>} workspaceFiles - Project files to stage.
 * @returns {Promise<string>} Created temporary workspace path.
 */
const stageWorkspaceInTempDir = async (workspaceFiles) => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nf-sandbox-'));

  try {
    for (const file of workspaceFiles) {
      const { normalizedPath } = assertSafeWorkspacePath(file.filePath);
      const targetPath = path.resolve(tempRoot, normalizedPath);

      if (!targetPath.startsWith(`${tempRoot}${path.sep}`)) {
        throw new AppError('Resolved path escaped sandbox root.', 400, 'UNSAFE_FILE_PATH');
      }

      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, String(file.content || ''), 'utf8');
    }

    return tempRoot;
  } catch (error) {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
};

/**
 * Force-remove a temporary container by name in case a timeout aborted execution.
 *
 * @param {string} containerName - Ephemeral container identifier.
 * @returns {Promise<void>}
 */
const cleanupContainer = async (containerName) => {
  await execFileAsync('docker', ['rm', '-f', containerName], {
    timeout: 4000,
    env: { PATH: process.env.PATH || '' },
  }).catch(() => {});
};

/**
 * Execute generated test files strictly inside a hardened temporary Docker container.
 * Refuses execution immediately if Docker cannot be verified.
 *
 * @param {object} params
 * @param {Array<{ filePath: string, content: string }>} params.workspaceFiles - Project files staged read-only.
 * @param {string[]} params.testFilePaths - Validated test files to execute via `node --test`.
 * @param {number} [params.timeoutMs=20000] - Hard container execution timeout.
 * @returns {Promise<{ stdout: string, stderr: string, exitCode: number, timedOut: boolean, durationMs: number }>}
 */
const runTestsInDockerSandbox = async ({
  workspaceFiles,
  testFilePaths,
  timeoutMs = DEFAULT_SANDBOX_TIMEOUT_MS,
}) => {
  const availability = await checkDockerSandboxAvailability();
  if (!availability.available) {
    throw new AppError(
      `Isolated Docker sandbox is unavailable: ${availability.reason} Direct host execution is blocked for security.`,
      503,
      'SANDBOX_UNAVAILABLE',
      { reason: availability.reason }
    );
  }

  const workDir = await stageWorkspaceInTempDir(workspaceFiles);
  const containerName = `nf-test-${crypto.randomUUID().slice(0, 12)}`;
  const startedAt = Date.now();

  try {
    const args = buildDockerRunArgs({
      containerName,
      workDir,
      testFilePaths,
      image: DEFAULT_SANDBOX_IMAGE,
    });

    try {
      const { stdout, stderr } = await execFileAsync('docker', args, {
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        env: { PATH: process.env.PATH || '' },
      });

      return {
        stdout: capStreamOutput(stdout),
        stderr: capStreamOutput(stderr),
        exitCode: 0,
        timedOut: false,
        durationMs: Date.now() - startedAt,
      };
    } catch (execError) {
      const timedOut = Boolean(execError?.killed || execError?.signal === 'SIGTERM');
      if (timedOut) {
        await cleanupContainer(containerName);
      }

      return {
        stdout: capStreamOutput(execError?.stdout || ''),
        stderr: capStreamOutput(execError?.stderr || execError?.message || ''),
        exitCode: typeof execError?.code === 'number' ? execError.code : 1,
        timedOut,
        durationMs: Date.now() - startedAt,
      };
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
};

module.exports = {
  DEFAULT_SANDBOX_IMAGE,
  validateSandboxImage,
  buildDockerRunArgs,
  checkDockerSandboxAvailability,
  runTestsInDockerSandbox,
};
