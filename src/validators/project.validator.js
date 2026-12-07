/**
 * Project Input Validators (Zod)
 * Validates incoming request payloads, URL parameters, and query filters for /api/projects.
 * Note: Notice "owner" is intentionally NOT accepted in createProjectSchema or updateProjectSchema;
 * the backend always sets project ownership from req.user._id.
 */
const { z } = require('zod');
const mongoose = require('mongoose');
const { PROJECT_STATUSES } = require('../models/Project.model');
const { SUPPORTED_GEMINI_MODELS } = require('../models/User.model');

const targetStackSchema = z.object({
  frontend: z.string().trim().min(1).max(120).optional(),
  backend: z.string().trim().min(1).max(120).optional(),
  database: z.string().trim().min(1).max(120).optional(),
});

const projectAiPreferencesSchema = z.object({
  preferredModel: z.enum(['', ...SUPPORTED_GEMINI_MODELS]).optional(),
  temperature: z.number().min(0).max(1.5).nullable().optional(),
  customInstructions: z.string().trim().max(1000).optional(),
});

const createProjectSchema = z.object({
  name: z
    .string({ required_error: 'Project name is required.' })
    .trim()
    .min(3, 'Project name must be at least 3 characters.')
    .max(120, 'Project name cannot exceed 120 characters.'),
  description: z
    .string({ required_error: 'Project description is required.' })
    .trim()
    .min(15, 'Project description must be at least 15 characters.')
    .max(4000, 'Project description cannot exceed 4000 characters.'),
  targetStack: targetStackSchema.optional(),
  aiPreferences: projectAiPreferencesSchema.optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  currentStage: z.string().trim().min(2).max(80).optional(),
});

const updateProjectSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, 'Project name must be at least 3 characters.')
      .max(120, 'Project name cannot exceed 120 characters.')
      .optional(),
    description: z
      .string()
      .trim()
      .min(15, 'Project description must be at least 15 characters.')
      .max(4000, 'Project description cannot exceed 4000 characters.')
      .optional(),
    targetStack: targetStackSchema.optional(),
    aiPreferences: projectAiPreferencesSchema.optional(),
    status: z.enum(PROJECT_STATUSES).optional(),
    currentStage: z.string().trim().min(2).max(80).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update.',
  });

const listProjectsQuerySchema = z.object({
  search: z.string().trim().max(120).optional().default(''),
  status: z.enum(['all', ...PROJECT_STATUSES]).optional().default('all'),
  sort: z.enum(['updated', 'newest', 'oldest']).optional().default('updated'),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

const projectIdParamSchema = z.object({
  id: z
    .string()
    .trim()
    .refine((value) => mongoose.Types.ObjectId.isValid(value), {
      message: 'Invalid project identifier.',
    }),
});

module.exports = {
  createProjectSchema,
  updateProjectSchema,
  listProjectsQuerySchema,
  projectIdParamSchema,
};
