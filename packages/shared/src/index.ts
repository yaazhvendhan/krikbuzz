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

export const wsQuerySchema = z.object({
  matchId: z.string().trim().min(1),
  since: z.coerce.number().int().nonnegative().default(0),
});
export type WsQuery = z.infer<typeof wsQuerySchema>;

export const commentaryFrameSchema = z.object({
  type: z.literal('commentary'),
  seq: z.number().int().positive(),
  matchId: z.string().min(1),
  commentary: z.string(),
});
export type CommentaryFrame = z.infer<typeof commentaryFrameSchema>;

export const chatFrameSchema = z.object({
  type: z.literal('chat'),
  id: z.string().uuid(),
  matchId: z.string().min(1),
  userId: z.string().uuid(),
  userName: z.string().min(1),
  text: z.string().min(1),
  createdAt: z.string(),
});
export type ChatFrame = z.infer<typeof chatFrameSchema>;

export const leaderboardUpdateFrameSchema = z.object({
  type: z.literal('leaderboard_update'),
  matchId: z.string().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().positive(),
});
export type LeaderboardUpdateFrame = z.infer<typeof leaderboardUpdateFrameSchema>;

export const inningsSummaryFrameSchema = z.object({
  type: z.literal('innings_summary'),
  matchId: z.string().min(1),
  cycleId: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  highlights: z.array(z.string()).length(3),
});
export type InningsSummaryFrame = z.infer<typeof inningsSummaryFrameSchema>;

export const matchResetFrameSchema = z.object({
  type: z.literal('match_reset'),
  matchId: z.string().min(1),
  cycleId: z.number().int().positive(),
});
export type MatchResetFrame = z.infer<typeof matchResetFrameSchema>;

export const wsServerFrameSchema = z.discriminatedUnion('type', [
  ballPayloadSchema,
  commentaryFrameSchema,
  chatFrameSchema,
  leaderboardUpdateFrameSchema,
  inningsSummaryFrameSchema,
  matchResetFrameSchema,
]);
export type WsServerFrame = z.infer<typeof wsServerFrameSchema>;

export const createPredictionRequestSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1),
  bucket: predictionBucketSchema,
});
export type CreatePredictionRequest = z.infer<typeof createPredictionRequestSchema>;

export const predictionSchema = z.object({
  id: z.string().uuid(),
  matchId: z.string().min(1),
  cycleId: z.number().int().positive(),
  userId: z.string().uuid(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1),
  bucket: predictionBucketSchema,
  pointsAwarded: z.number().int().nullable(),
  createdAt: z.string(),
});
export type Prediction = z.infer<typeof predictionSchema>;

export const createPredictionResponseSchema = z.object({
  prediction: predictionSchema,
});
export type CreatePredictionResponse = z.infer<typeof createPredictionResponseSchema>;

export const leaderboardEntrySchema = z.object({
  rank: z.number().int().positive(),
  userId: z.string().uuid(),
  name: z.string().min(1),
  points: z.number().int().nonnegative(),
  predictionsCount: z.number().int().nonnegative(),
  exactHits: z.number().int().nonnegative(),
});
export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;

export const leaderboardResponseSchema = z.object({
  matchId: z.string().min(1),
  leaderboard: z.array(leaderboardEntrySchema),
});
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;

export const postChatRequestSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty')
    .max(300, 'Message must be 300 characters or fewer'),
});
export type PostChatRequest = z.infer<typeof postChatRequestSchema>;

export const chatMessageSchema = z.object({
  id: z.string().uuid(),
  matchId: z.string().min(1),
  userId: z.string().uuid(),
  userName: z.string().min(1),
  text: z.string().min(1),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const postChatResponseSchema = z.object({
  message: chatMessageSchema,
});
export type PostChatResponse = z.infer<typeof postChatResponseSchema>;

export const chatHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ChatHistoryQuery = z.infer<typeof chatHistoryQuerySchema>;

export const chatHistoryResponseSchema = z.object({
  matchId: z.string().min(1),
  messages: z.array(chatMessageSchema),
});
export type ChatHistoryResponse = z.infer<typeof chatHistoryResponseSchema>;

export const askRequestSchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, 'Question cannot be empty')
    .max(300, 'Question must be 300 characters or fewer'),
});
export type AskRequest = z.infer<typeof askRequestSchema>;

export const askResponseSchema = z.object({
  answer: z.string(),
});
export type AskResponse = z.infer<typeof askResponseSchema>;

export const inningsSummaryRecordSchema = z.object({
  cycleId: z.number().int().positive(),
  innings: z.union([z.literal(1), z.literal(2)]),
  highlights: z.array(z.string()).length(3),
  generatedAt: z.string(),
});
export type InningsSummaryRecord = z.infer<typeof inningsSummaryRecordSchema>;

export const vapidPublicKeyResponseSchema = z.object({
  publicKey: z.string().nullable(),
});
export type VapidPublicKeyResponse = z.infer<typeof vapidPublicKeyResponseSchema>;

export const pushSubscribeRequestSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});
export type PushSubscribeRequest = z.infer<typeof pushSubscribeRequestSchema>;

export const pushSubscribeResponseSchema = z.object({
  subscribed: z.literal(true),
});
export type PushSubscribeResponse = z.infer<typeof pushSubscribeResponseSchema>;

export const cachedScorecardSchema = z.object({
  match: matchSummarySchema,
  balls: z.array(ballPayloadSchema),
  cachedAt: z.string(),
});
export type CachedScorecard = z.infer<typeof cachedScorecardSchema>;
