/**
 * Developer Agent & Code Generation Studio Validators (Zod)
 * Validates:
 * 1. API inputs for task code generation, manual Monaco edits, AI regeneration,
 *    explicit overwrite confirmation, and version restoration.
 * 2. Route params (:fileId, :version) and query params (?filePath=).
 * 3. Structured JSON outputs returned by Gemini for initial generation and regeneration.
 */
const { z } = require('zod');
const mongoose = require('mongoose');
const { validateWorkspacePath } = require('../utils/pathSecurity');

/**
 * Reusable Zod schema that normalizes and validates safe project-relative file paths.
 * Rejects path traversal (".."), absolute paths, drive letters, and restricted folders.
 */
const safeFilePathSchema = z
  .string({ required_error: 'File path is required.' })
  .trim()
  .superRefine((value, ctx) => {
    const check = validateWorkspacePath(value);
    if (!check.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: check.reason,
      });
    }
  })
  .transform((value) => validateWorkspacePath(value).normalizedPath);

/**
 * Validate :fileId route parameters as MongoDB ObjectIds.
 */
const fileIdParamSchema = z.object({
  fileId: z
    .string()
    .trim()
    .refine((value) => mongoose.Types.ObjectId.isValid(value), {
      message: 'Invalid generated file identifier.',
    }),
});

/**
 * Validate :id (project ID) and :version (positive integer) route parameters.
 */
const fileVersionParamSchema = z.object({
  id: z
    .string()
    .trim()
    .refine((value) => mongoose.Types.ObjectId.isValid(value), {
      message: 'Invalid project identifier.',
    }),
  version: z.coerce
    .number()
    .int('Version must be an integer.')
    .min(1, 'Version must be at least 1.'),
});

/**
 * Validate ?filePath= query parameters for file version history lookups.
 */
const filePathQuerySchema = z.object({
  filePath: safeFilePathSchema,
});

/**
 * Request body schema for starting a Developer Agent task code generation run.
 */
const generateTaskCodeSchema = z.object({
  taskId: z
    .string({ required_error: 'A task ID from the development plan is required.' })
    .trim()
    .min(1, 'Task ID cannot be empty.')
    .max(60, 'Task ID cannot exceed 60 characters.'),
  instructions: z
    .string()
    .trim()
    .max(1500, 'Developer instructions cannot exceed 1500 characters.')
    .optional()
    .default(''),
  relevantFilePaths: z
    .array(safeFilePathSchema)
    .max(12, 'Select at most 12 existing reference files.')
    .optional()
    .default([]),
});

/**
 * Zod schema validating a single file item inside Gemini's Developer Agent JSON response.
 */
const generatedFileOutputItemSchema = z.object({
  filePath: safeFilePathSchema,
  fileName: z.string().trim().min(1).max(120),
  language: z.string().trim().min(1).max(40),
  content: z.string().min(1, 'Generated file content cannot be empty.').max(200000),
  purpose: z.string().trim().min(3).max(500),
  dependencies: z.array(z.string().trim().min(1).max(200)).default([]),
  relatedTaskId: z.string().trim().min(1).max(60),
});

/**
 * Complete Zod output contract for Developer Agent task-based code generation.
 * Ensures unvalidated AI output is never trusted or saved to MongoDB.
 */
const developerGenerateOutputSchema = z
  .object({
    generationSummary: z.string().trim().min(10).max(3000),
    files: z.array(generatedFileOutputItemSchema).min(1).max(15),
    filesCreated: z.array(z.string().trim().min(1)).default([]),
    filesUpdated: z.array(z.string().trim().min(1)).default([]),
    implementationDecisions: z.array(z.string().trim().min(1)).min(1),
    requiredDependencies: z.array(z.string().trim().min(1)).default([]),
    potentialIssues: z.array(z.string().trim().min(1)).default([]),
    verificationSteps: z.array(z.string().trim().min(1)).min(1),
  })
  .superRefine((data, ctx) => {
    const seen = new Set();
    data.files.forEach((file, index) => {
      if (seen.has(file.filePath)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['files', index, 'filePath'],
          message: `Duplicate generated file path "${file.filePath}" in AI output.`,
        });
      }
      seen.add(file.filePath);
    });
  });

/**
 * Request body schema for saving manual edits made in Monaco Editor.
 */
const saveFileEditSchema = z.object({
  filePath: safeFilePathSchema,
  content: z
    .string({ required_error: 'File content is required.' })
    .min(1, 'File content cannot be empty.')
    .max(300000, 'File content cannot exceed 300,000 characters.'),
  language: z.string().trim().min(1).max(40).optional(),
  changeSummary: z
    .string()
    .trim()
    .max(500, 'Change summary cannot exceed 500 characters.')
    .optional()
    .default('Manual edit saved in Code Generation Studio.'),
});

/**
 * Request body schema for explicitly approving and saving proposed overwrite files.
 */
const approveProposedFilesSchema = z.object({
  taskId: z.string().trim().min(1).max(60).optional(),
  agentRunId: z
    .string()
    .trim()
    .refine((value) => mongoose.Types.ObjectId.isValid(value), {
      message: 'Invalid agentRunId.',
    })
    .optional(),
  generationSummary: z.string().trim().max(3000).optional(),
  files: z
    .array(
      z.object({
        filePath: safeFilePathSchema,
        fileName: z.string().trim().min(1).max(120).optional(),
        language: z.string().trim().min(1).max(40).optional(),
        content: z.string().min(1).max(300000),
        purpose: z.string().trim().max(500).optional(),
        dependencies: z.array(z.string().trim().min(1).max(200)).optional().default([]),
        relatedTaskId: z.string().trim().max(60).optional(),
        changeSummary: z.string().trim().max(500).optional(),
        editSource: z
          .enum(['ai_generated', 'ai_regenerated', 'debugger_fix', 'ai_test'])
          .optional()
          .default('ai_generated'),
        approveOverwrite: z.literal(true, {
          errorMap: () => ({
            message: 'Explicit user overwrite approval is required before replacing an existing file.',
          }),
        }),
      })
    )
    .min(1, 'Provide at least one approved file update.')
    .max(15),
});

/**
 * Request body schema for asking Gemini to revise/regenerate an existing file.
 */
const regenerateFileSchema = z.object({
  filePath: safeFilePathSchema,
  modificationRequest: z
    .string({ required_error: 'Modification instructions are required.' })
    .trim()
    .min(5, 'Modification instructions must be at least 5 characters.')
    .max(1500, 'Modification instructions cannot exceed 1500 characters.'),
  currentContent: z.string().max(300000).optional(),
  taskId: z.string().trim().max(60).optional(),
});

/**
 * Structured Zod output schema expected from Gemini when regenerating an existing file.
 */
const developerRegenerateOutputSchema = z.object({
  filePath: safeFilePathSchema,
  fileName: z.string().trim().min(1).max(120),
  language: z.string().trim().min(1).max(40),
  content: z.string().min(1, 'Regenerated file content cannot be empty.').max(200000),
  purpose: z.string().trim().min(3).max(500),
  dependencies: z.array(z.string().trim().min(1).max(200)).default([]),
  changeSummary: z.string().trim().min(5).max(1500),
  implementationDecisions: z.array(z.string().trim().min(1)).min(1),
  potentialIssues: z.array(z.string().trim().min(1)).default([]),
  verificationSteps: z.array(z.string().trim().min(1)).min(1),
});

/**
 * Request body schema for restoring a previous version after user confirmation.
 */
const restoreFileVersionSchema = z.object({
  filePath: safeFilePathSchema,
  targetVersion: z.coerce
    .number()
    .int('Target version must be an integer.')
    .min(1, 'Target version must be at least 1.'),
  confirmRestore: z.literal(true, {
    errorMap: () => ({
      message: 'Explicit confirmation is required before restoring a previous file version.',
    }),
  }),
});

module.exports = {
  safeFilePathSchema,
  fileIdParamSchema,
  fileVersionParamSchema,
  filePathQuerySchema,
  generateTaskCodeSchema,
  generatedFileOutputItemSchema,
  developerGenerateOutputSchema,
  saveFileEditSchema,
  approveProposedFilesSchema,
  regenerateFileSchema,
  developerRegenerateOutputSchema,
  restoreFileVersionSchema,
};
