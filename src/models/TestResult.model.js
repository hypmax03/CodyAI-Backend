const mongoose = require('mongoose');

/**
 * TestResult Model (collection: "testresults")
 * Tracks generated test cases separately from genuine Docker sandbox execution results.
 * Critical Rule: Newly generated tests always start with executionStatus="not_executed"
 * and passedCount=0 until actually executed inside an isolated container.
 */
const individualTestCaseSchema = new mongoose.Schema(
  {
    testName: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    relatedTaskId: { type: String, trim: true, default: '' },
    testFilePath: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: [
        'unit',
        'integration',
        'api',
        'component',
        'validation',
        'error_handling',
        'security',
      ],
      required: true,
    },
    expectedBehavior: { type: String, required: true, trim: true },
    executionStatus: {
      type: String,
      enum: [
        'not_executed',
        'passed',
        'failed',
        'skipped',
        'error',
        'sandbox_unavailable',
      ],
      default: 'not_executed',
    },
    actualOutput: { type: String, default: '' },
    errorDetails: { type: String, default: '' },
    durationMs: { type: Number, default: null },
  },
  { _id: false }
);

const testResultSchema = new mongoose.Schema(
  {
    project: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true,
    },
    agentRun: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AgentRun',
      default: null,
    },
    executionRunId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AgentRun',
      default: null,
    },
    taskId: {
      type: String,
      trim: true,
      default: null,
    },
    framework: {
      type: String,
      trim: true,
      default: 'node:test',
    },
    testFiles: {
      type: [String],
      default: [],
    },
    generationSummary: {
      type: String,
      trim: true,
      default: '',
    },
    recommendedRunNotes: {
      type: [String],
      default: [],
    },
    tests: {
      type: [individualTestCaseSchema],
      default: [],
    },
    summary: {
      generatedCount: { type: Number, default: 0 },
      executedCount: { type: Number, default: 0 },
      passedCount: { type: Number, default: 0 },
      failedCount: { type: Number, default: 0 },
      skippedCount: { type: Number, default: 0 },
    },
    executionState: {
      type: String,
      enum: [
        'generated_not_executed',
        'executed_passed',
        'executed_failed',
        'sandbox_unavailable',
        'execution_error',
      ],
      default: 'generated_not_executed',
    },
    sandboxOutput: {
      stdout: { type: String, default: '' },
      stderr: { type: String, default: '' },
      exitCode: { type: Number, default: null },
      timedOut: { type: Boolean, default: false },
      durationMs: { type: Number, default: null },
      blockedReason: { type: String, default: null },
    },
    executionApprovedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    executedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

testResultSchema.index({ project: 1, createdAt: -1 });

testResultSchema.set('toJSON', {
  /**
   * Strip internal Mongoose __v metadata when serializing TestResult records.
   */
  transform(_doc, ret) {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('TestResult', testResultSchema);
