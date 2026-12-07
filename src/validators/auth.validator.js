/**
 * Authentication Input Validators (Zod)
 * Validates incoming request bodies for registration and login BEFORE controllers run.
 * Note: Notice we intentionally do NOT include "role" here so users cannot pass role="admin".
 */
const { z } = require('zod');
const {
  SUPPORTED_GEMINI_MODELS,
  RESPONSE_STYLES,
} = require('../models/User.model');

const passwordRuleSchema = z
  .string({ required_error: 'Password is required.' })
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password cannot exceed 128 characters.')
  .regex(/[A-Za-z]/, 'Password must include at least one letter.')
  .regex(/[0-9]/, 'Password must include at least one number.');

const registerSchema = z.object({
  name: z
    .string({ required_error: 'Name is required.' })
    .trim()
    .min(2, 'Name must be at least 2 characters.')
    .max(100, 'Name cannot exceed 100 characters.'),
  email: z
    .string({ required_error: 'Email is required.' })
    .trim()
    .toLowerCase()
    .email('Please enter a valid email address.'),
  password: passwordRuleSchema,
});

const loginSchema = z.object({
  email: z
    .string({ required_error: 'Email is required.' })
    .trim()
    .toLowerCase()
    .email('Please enter a valid email address.'),
  password: z
    .string({ required_error: 'Password is required.' })
    .min(1, 'Password is required.')
    .max(128),
});

/**
 * Schema for updating display name and/or personal AI preferences via PATCH /api/auth/me.
 * Intentionally excludes role, plan, email, and passwordHash for security.
 */
const updateProfileSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters.')
      .max(100, 'Name cannot exceed 100 characters.')
      .optional(),
    aiPreferences: z
      .object({
        preferredModel: z.enum(SUPPORTED_GEMINI_MODELS).optional(),
        temperature: z.number().min(0).max(1.5).optional(),
        responseStyle: z.enum(RESPONSE_STYLES).optional(),
      })
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update.',
  });

/**
 * Schema for securely changing a signed-in user's password via PUT /api/auth/password.
 */
const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ required_error: 'Current password is required.' })
      .min(1, 'Current password is required.')
      .max(128),
    newPassword: passwordRuleSchema,
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    path: ['newPassword'],
    message: 'New password must be different from your current password.',
  });

module.exports = {
  registerSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
};
