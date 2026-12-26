import {
  askResponseSchema,
  authResponseSchema,
  ballsResponseSchema,
  chatHistoryResponseSchema,
  createPredictionResponseSchema,
  errorResponseSchema,
  leaderboardResponseSchema,
  matchesResponseSchema,
  postChatResponseSchema,
  simulateBallResponseSchema,
  type AuthResponse,
  type BallPayload,
  type ChatMessage,
  type CreatePredictionRequest,
  type LeaderboardEntry,
  type MatchSummary,
  type Prediction,
  type SimulateBallRequest,
} from '@krikbuzz/shared';

export class ApiError extends Error {
  public readonly status: number;
  public readonly reason?: string;
  public readonly retryAfterSeconds?: number;

  constructor(status: number, message: string, reason?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export async function parseApiError(response: Response): Promise<ApiError> {
  let message = `Request failed (${response.status})`;
  let reason: string | undefined;

  try {
    const raw: unknown = await response.json();
    const parsed = errorResponseSchema.safeParse(raw);
    if (parsed.success) {
      message = parsed.data.error;
      reason = parsed.data.reason;
    }
  } catch {
    // Fallback to HTTP status message
  }

  const retryHeader = response.headers.get('Retry-After');
  const parsedRetry = retryHeader ? Number(retryHeader) : NaN;
  const retryAfterSeconds =
    Number.isFinite(parsedRetry) && parsedRetry > 0 ? Math.ceil(parsedRetry) : undefined;

  return new ApiError(response.status, message, reason, retryAfterSeconds);
}

async function requestJson(
  url: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<unknown> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    throw await parseApiError(response);
  }
  return response.json();
}

export async function fetchMatches(): Promise<MatchSummary[]> {
  const data = await requestJson('/api/matches');
  return matchesResponseSchema.parse(data).matches;
}

export async function fetchBalls(matchId: string, since = 0): Promise<BallPayload[]> {
  const data = await requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${encodeURIComponent(String(since))}`,
  );
  return ballsResponseSchema.parse(data).balls;
}

export async function signupUser(payload: {
  email: string;
  password: string;
  name: string;
}): Promise<AuthResponse> {
  const data = await requestJson('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return authResponseSchema.parse(data);
}

export async function loginUser(payload: {
  email: string;
  password: string;
}): Promise<AuthResponse> {
  const data = await requestJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return authResponseSchema.parse(data);
}

export async function submitPrediction(
  matchId: string,
  token: string,
  payload: CreatePredictionRequest,
): Promise<Prediction> {
  const data = await requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    token,
  );
  return createPredictionResponseSchema.parse(data).prediction;
}

export async function fetchLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const data = await requestJson(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
  return leaderboardResponseSchema.parse(data).leaderboard;
}

export async function fetchChatHistory(matchId: string, limit = 50): Promise<ChatMessage[]> {
  const data = await requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/chat?limit=${encodeURIComponent(String(limit))}`,
  );
  return chatHistoryResponseSchema.parse(data).messages;
}

export async function postChatMessage(
  matchId: string,
  token: string,
  text: string,
): Promise<ChatMessage> {
  const data = await requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    {
      method: 'POST',
      body: JSON.stringify({ text }),
    },
    token,
  );
  return postChatResponseSchema.parse(data).message;
}

export async function askMatch(matchId: string, question: string): Promise<string> {
  const data = await requestJson(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: 'POST',
    body: JSON.stringify({ question }),
  });
  return askResponseSchema.parse(data).answer;
}

export async function simulateDelivery(
  matchId: string,
  token: string,
  override?: SimulateBallRequest,
): Promise<BallPayload> {
  const data = await requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    {
      method: 'POST',
      body: JSON.stringify(override ?? {}),
    },
    token,
  );
  return simulateBallResponseSchema.parse(data).ball;
}
