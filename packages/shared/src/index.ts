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

export const authUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
  role: userRoleSchema,
});
export type AuthUser = z.infer<typeof authUserSchema>;

export const signupRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().trim().min(1, 'Name is required'),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

export const loginRequestSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1, 'Password is required'),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const authResponseSchema = z.object({
  token: z.string().min(1),
  user: authUserSchema,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

export const jwtClaimsSchema = z.object({
  sub: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
  role: userRoleSchema,
  iat: z.number().int().optional(),
  exp: z.number().int().optional(),
});
export type JwtClaims = z.infer<typeof jwtClaimsSchema>;

export const ballPayloadSchema = z.object({
  type: z.literal('ball'),
  seq: z.number().int().positive(),
  matchId: z.string().min(1),
  cycleId: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().positive(),
  ballInOver: z.number().int().min(0).max(6),
  isLegal: z.boolean(),
  runsBatter: z.number().int().nonnegative(),
  runsExtras: z.number().int().nonnegative(),
  extraType: extraTypeSchema,
  isWicket: z.boolean(),
  wicketType: z.string().nullable(),
  batter: z.string().min(1),
  bowler: z.string().min(1),
  commentary: z.string().nullable(),
  scoreboard: scoreboardSchema,
  createdAt: z.string(),
});
export type BallPayload = z.infer<typeof ballPayloadSchema>;

export const matchSummarySchema = z.object({
  id: z.string().min(1),
  teamA: z.string().min(1),
  teamB: z.string().min(1),
  status: matchStatusSchema,
  currentCycle: z.number().int().positive(),
  currentInnings: z.union([z.literal(1), z.literal(2)]),
  oversLimit: z.number().int().positive(),
  scoreboard: scoreboardSchema,
  latestSeq: z.number().int().nonnegative(),
});
export type MatchSummary = z.infer<typeof matchSummarySchema>;

export const matchesResponseSchema = z.object({
  matches: z.array(matchSummarySchema),
});
export type MatchesResponse = z.infer<typeof matchesResponseSchema>;

export const ballsQuerySchema = z.object({
  since: z.coerce.number().int().nonnegative().default(0),
});
export type BallsQuery = z.infer<typeof ballsQuerySchema>;

export const ballsResponseSchema = z.object({
  balls: z.array(ballPayloadSchema),
});
export type BallsResponse = z.infer<typeof ballsResponseSchema>;

export const simulateBallRequestSchema = z
  .object({
    runsBatter: z.number().int().min(0).max(7).optional(),
    runsExtras: z.number().int().min(0).max(7).optional(),
    extraType: extraTypeSchema.optional(),
    isWicket: z.boolean().optional(),
    wicketType: z.string().trim().min(1).nullable().optional(),
    batter: z.string().trim().min(1).optional(),
    bowler: z.string().trim().min(1).optional(),
  })
  .optional();
export type SimulateBallRequest = z.infer<typeof simulateBallRequestSchema>;

export const simulateBallResponseSchema = z.object({
  ball: ballPayloadSchema,
});
export type SimulateBallResponse = z.infer<typeof simulateBallResponseSchema>;
