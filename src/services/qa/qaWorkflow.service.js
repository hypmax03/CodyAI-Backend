/**
 * QA Workflow Service (Reviewer, Debugger & Testing Persistence)
 * Coordinates MongoDB storage for ReviewResult and TestResult records, queries Debugger
 * run history, applies user-approved Debugger fixes into new GeneratedFile versions,
 * and gates Docker sandbox test execution behind explicit user confirmation.
 */
const { AgentRun, GeneratedFile, ReviewResult, TestResult } = require('../../models');
const AppError = require('../../utils/AppError');
const generatedFileService = require('../code/generatedFile.service');
const dockerSandbox = require('./dockerSandbox.service');

/**
 * Gather latest project GeneratedFile records scoped for focused QA context.
 * Optionally filters down to requested file paths when supplied by the user.
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.projectId
 * @param {string[]} [params.filePaths] - Optional target file paths to inspect.
 * @returns {Promise<Array<object>>} Latest GeneratedFile objects for QA prompts.
 */
const loadTargetProjectFilesForQa = async ({ projectId, filePaths = [] }) => {
  const latestFiles = await generatedFileService.listLatestProjectFiles(projectId);
  if (latestFiles.length === 0) {
    throw new AppError(
      'No generated files found for this project. Generate code in the Code Studio before running QA agents.',
      400,
      'GENERATED_FILES_REQUIRED'
    );
  }

  if (Array.isArray(filePaths) && filePaths.length > 0) {
    const requestedSet = new Set(filePaths);
    const matched = latestFiles.filter((file) => requestedSet.has(file.filePath));
    if (matched.length === 0) {
      throw new AppError(
        'None of the selected file paths exist in this project.',
        404,
        'GENERATED_FILE_NOT_FOUND'
      );
    }
    return matched;
  }

  // Keep prompt context focused to the 6 most recently updated non-test files first.
  return latestFiles
    .slice()
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .slice(0, 6);
};

/**
 * Persist a completed Reviewer Agent audit into MongoDB ReviewResult history.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project
 * @param {object} params.user
 * @param {import('mongoose').Types.ObjectId} params.agentRunId
 * @param {string|null} [params.taskId]
 * @param {Array<object>} params.targetFiles
 * @param {object} params.reviewData
 * @returns {Promise<object>} Saved ReviewResult JSON record.
 */
const saveReviewResult = async ({
  project,
  user,
  agentRunId,
  taskId = null,
  targetFiles,
  reviewData,
}) => {
  const created = await ReviewResult.create({
    project: project._id,
    agentRun: agentRunId,
    taskId,
    reviewedFiles: targetFiles.map((file) => ({
      filePath: file.filePath,
      version: file.version,
    })),
    reviewSummary: reviewData.reviewSummary,
    reviewStatus: reviewData.reviewStatus,
    findings: reviewData.findings.map((finding) => ({
      ...finding,
      findingOrigin: 'ai_review',
    })),
    positiveObservations: reviewData.positiveObservations || [],
    failedAcceptanceCriteria: reviewData.failedAcceptanceCriteria || [],
    recommendedNextActions: reviewData.recommendedNextActions || [],
    createdBy: user._id,
  });

  return created.toJSON();
};

/**
 * Retrieve the latest review result and full review history for an authorized project.
 *
 * @param {import('mongoose').Types.ObjectId|string} projectId
 * @returns {Promise<{ latestReview: object|null, history: Array<object> }>}
 */
const getProjectReviewHistory = async (projectId) => {
  const docs = await ReviewResult.find({ project: projectId })
    .sort({ createdAt: -1 })
    .limit(20);

  const history = docs.map((doc) => doc.toJSON());
  return {
    latestReview: history[0] || null,
    history,
  };
};

/**
 * Retrieve recent Debugger Agent execution runs (diagnosis & proposed patches) for a project.
 *
 * @param {import('mongoose').Types.ObjectId|string} projectId
 * @returns {Promise<Array<object>>} Recent debugger AgentRun records.
 */
const getProjectDebugHistory = async (projectId) => {
  const runs = await AgentRun.find({
    project: projectId,
    agentName: 'debugger',
  })
    .sort({ createdAt: -1 })
    .limit(20);

  return runs.map((run) => run.toJSON());
};

/**
 * Save explicitly user-approved Debugger proposed file fixes as new GeneratedFile versions.
 * Reuses generatedFileService.applyApprovedFileUpdates so older versions remain untouched.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project
 * @param {object} params.user
 * @param {string} [params.agentRunId]
 * @param {Array<object>} params.files
 * @returns {Promise<Array<object>>} Newly saved GeneratedFile records.
 */
const applyApprovedDebuggerFixes = async ({ project, user, agentRunId, files }) => {
  const taggedFiles = files.map((file) => ({
    ...file,
    editSource: 'debugger_fix',
    changeSummary: file.changeSummary || 'Applied user-approved Debugger Agent fix.',
  }));

  return generatedFileService.applyApprovedFileUpdates({
    project,
    user,
    agentRunId,
    generationSummary: 'Debugger Agent approved fix.',
    files: taggedFiles,
  });
};

/**
 * Save generated test files safely into GeneratedFile (without overwriting existing files silently)
 * and record a TestResult document in "generated_not_executed" state.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project
 * @param {object} params.user
 * @param {import('mongoose').Types.ObjectId} params.agentRunId
 * @param {string|null} [params.taskId]
 * @param {object} params.testingData - Validated Testing Agent output.
 * @returns {Promise<{ testResult: object, savedTestFiles: Array<object>, proposedTestUpdates: Array<object> }>}
 */
const saveGeneratedTestSuite = async ({
  project,
  user,
  agentRunId,
  taskId = null,
  testingData,
}) => {
  const taggedTestFiles = testingData.testFiles.map((file) => ({
    ...file,
    relatedTaskId: file.relatedTaskId || taskId || '',
  }));

  const { brandNewFiles, conflictingFiles } =
    await generatedFileService.partitionGeneratedFilesByExistence(
      project._id,
      taggedTestFiles
    );

  let savedTestFiles = [];
  if (brandNewFiles.length > 0) {
    const docs = await GeneratedFile.insertMany(
      brandNewFiles.map((file) => ({
        project: project._id,
        agentRun: agentRunId,
        taskId: file.relatedTaskId || taskId || null,
        filePath: file.filePath,
        fileName: file.fileName,
        language: file.language || 'javascript',
        content: file.content,
        purpose: file.purpose,
        dependencies: file.dependencies || [],
        version: 1,
        generationSummary: testingData.generationSummary,
        changeSummary: 'Generated test suite by Testing Agent.',
        editSource: 'ai_test',
        reviewStatus: 'pending',
        createdBy: user._id,
      }))
    );
    savedTestFiles = docs.map((d) => ({ ...d.toJSON(), totalVersions: 1 }));
  }

  // Every generated test MUST start as "not_executed" (never marked passed before running).
  const initialTests = testingData.tests.map((testCase) => ({
    ...testCase,
    executionStatus: 'not_executed',
    actualOutput: '',
    errorDetails: '',
    durationMs: null,
  }));

  const createdTestResult = await TestResult.create({
    project: project._id,
    agentRun: agentRunId,
    taskId,
    framework: testingData.framework || 'node:test',
    testFiles: testingData.testFiles.map((f) => f.filePath),
    generationSummary: testingData.generationSummary,
    recommendedRunNotes: testingData.recommendedRunNotes || [],
    tests: initialTests,
    summary: {
      generatedCount: initialTests.length,
      executedCount: 0,
      passedCount: 0,
      failedCount: 0,
      skippedCount: 0,
    },
    executionState: 'generated_not_executed',
    createdBy: user._id,
  });

  return {
    testResult: createdTestResult.toJSON(),
    savedTestFiles,
    proposedTestUpdates: conflictingFiles,
  };
};

/**
 * Retrieve the latest TestResult and execution history for a project.
 *
 * @param {import('mongoose').Types.ObjectId|string} projectId
 * @returns {Promise<{ latestResult: object|null, history: Array<object> }>}
 */
const getProjectTestResults = async (projectId) => {
  const docs = await TestResult.find({ project: projectId })
    .sort({ createdAt: -1 })
    .limit(20);

  const history = docs.map((doc) => doc.toJSON());
  return {
    latestResult: history[0] || null,
    history,
  };
};

/**
 * Parse TAP / Node test runner summary output into real pass/fail/skip counts.
 *
 * @param {string} stdout - Captured stdout from container `node --test`.
 * @param {number} exitCode - Container exit status code.
 * @param {number} generatedCount - Number of test entries in TestResult.
 * @returns {{ passed: number, failed: number, skipped: number }}
 */
const parseNodeTestCounts = (stdout, exitCode, generatedCount) => {
  const passMatch = stdout.match(/# pass (\d+)/i);
  const failMatch = stdout.match(/# fail (\d+)/i);
  const skipMatch = stdout.match(/# skipped (\d+)/i);

  if (passMatch || failMatch || skipMatch) {
    return {
      passed: passMatch ? Number(passMatch[1]) : 0,
      failed: failMatch ? Number(failMatch[1]) : 0,
      skipped: skipMatch ? Number(skipMatch[1]) : 0,
    };
  }

  return exitCode === 0
    ? { passed: generatedCount, failed: 0, skipped: 0 }
    : { passed: 0, failed: generatedCount, skipped: 0 };
};

/**
 * Execute an existing generated TestResult inside the isolated Docker sandbox
 * after explicit user approval. Updates the TestResult document with genuine execution state.
 *
 * @param {object} params
 * @param {import('mongoose').Document} params.project - Authorized Project document.
 * @param {object} params.user - Authenticated User document.
 * @param {string} params.testResultId - Target TestResult ID.
 * @returns {Promise<{ testResult: object, sandboxResult: object }>}
 */
const executeApprovedTestsInSandbox = async ({ project, user, testResultId }) => {
  const testResultDoc = await TestResult.findOne({
    _id: testResultId,
    project: project._id,
  });

  if (!testResultDoc) {
    throw new AppError(
      'Target test suite was not found for this project.',
      404,
      'TEST_RESULT_NOT_FOUND'
    );
  }

  const latestWorkspaceFiles = await generatedFileService.listLatestProjectFiles(
    project._id
  );
  const availablePaths = new Set(latestWorkspaceFiles.map((f) => f.filePath));
  const missingTestPaths = testResultDoc.testFiles.filter(
    (filePath) => !availablePaths.has(filePath)
  );

  if (missingTestPaths.length > 0) {
    throw new AppError(
      `Cannot execute tests because generated test file(s) are missing: ${missingTestPaths.join(', ')}. Approve pending test files first.`,
      400,
      'TEST_FILES_NOT_SAVED'
    );
  }

  try {
    const sandboxResult = await dockerSandbox.runTestsInDockerSandbox({
      workspaceFiles: latestWorkspaceFiles.map((f) => ({
        filePath: f.filePath,
        content: f.content,
      })),
      testFilePaths: testResultDoc.testFiles,
    });

    const parsedCounts = parseNodeTestCounts(
      sandboxResult.stdout,
      sandboxResult.exitCode,
      testResultDoc.tests.length
    );

    const overallStatus = sandboxResult.exitCode === 0 ? 'passed' : 'failed';
    testResultDoc.tests = testResultDoc.tests.map((item) => ({
      ...(typeof item.toObject === 'function' ? item.toObject() : item),
      executionStatus: overallStatus,
      actualOutput: sandboxResult.stdout || sandboxResult.stderr,
      errorDetails: sandboxResult.exitCode === 0 ? '' : sandboxResult.stderr,
      durationMs: sandboxResult.durationMs,
    }));

    testResultDoc.summary = {
      generatedCount: testResultDoc.tests.length,
      executedCount: parsedCounts.passed + parsedCounts.failed,
      passedCount: parsedCounts.passed,
      failedCount: parsedCounts.failed,
      skippedCount: parsedCounts.skipped,
    };
    testResultDoc.executionState =
      sandboxResult.exitCode === 0 ? 'executed_passed' : 'executed_failed';
    testResultDoc.sandboxOutput = {
      stdout: sandboxResult.stdout,
      stderr: sandboxResult.stderr,
      exitCode: sandboxResult.exitCode,
      timedOut: sandboxResult.timedOut,
      durationMs: sandboxResult.durationMs,
      blockedReason: null,
    };
    testResultDoc.executionApprovedBy = user._id;
    testResultDoc.executedAt = new Date();
    await testResultDoc.save();

    return {
      testResult: testResultDoc.toJSON(),
      sandboxResult,
    };
  } catch (error) {
    if (error.code === 'SANDBOX_UNAVAILABLE') {
      testResultDoc.executionState = 'sandbox_unavailable';
      testResultDoc.sandboxOutput = {
        stdout: '',
        stderr: '',
        exitCode: null,
        timedOut: false,
        durationMs: null,
        blockedReason: error.message,
      };
      testResultDoc.tests = testResultDoc.tests.map((item) => ({
        ...(typeof item.toObject === 'function' ? item.toObject() : item),
        executionStatus: 'sandbox_unavailable',
        errorDetails: error.message,
      }));
      testResultDoc.executionApprovedBy = user._id;
      await testResultDoc.save();
    }
    throw error;
  }
};

module.exports = {
  loadTargetProjectFilesForQa,
  saveReviewResult,
  getProjectReviewHistory,
  getProjectDebugHistory,
  applyApprovedDebuggerFixes,
  saveGeneratedTestSuite,
  getProjectTestResults,
  parseNodeTestCounts,
  executeApprovedTestsInSandbox,
};
