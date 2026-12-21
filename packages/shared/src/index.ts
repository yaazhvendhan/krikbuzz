import { z } from 'zod';

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const errorResponseSchema = z.object({
  error: z.string(),
  reason: z.string().optional(),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

export const userRoleSchema = z.enum(['fan', 'admin']);
export type UserRole = z.infer<typeof userRoleSchema>;

export const matchStatusSchema = z.enum(['live', 'innings_break', 'completed']);
export type MatchStatus = z.infer<typeof matchStatusSchema>;

export const extraTypeSchema = z.enum(['none', 'wide', 'noball', 'bye', 'legbye']);
export type ExtraType = z.infer<typeof extraTypeSchema>;

export const predictionBucketSchema = z.enum(['0-5', '6-10', '11+']);
export type PredictionBucket = z.infer<typeof predictionBucketSchema>;

export const scoreboardSchema = z.object({
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  overs: z.string(),
  runRate: z.number().nonnegative(),
  target: z.number().int().positive().nullable(),
});
export type Scoreboard = z.infer<typeof scoreboardSchema>;
