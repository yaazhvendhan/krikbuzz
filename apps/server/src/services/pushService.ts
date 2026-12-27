import type { BallPayload, PushSubscribeRequest } from '@krikbuzz/shared';
import * as webpush from 'web-push';
import type { QueryExecutor } from '../db/pool.js';

export interface StoredPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export type PushSenderFn = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<void>;

export interface PushServiceOptions {
  pool: QueryExecutor;
  vapidSubject?: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  sender?: PushSenderFn;
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void;
    error: (obj: Record<string, unknown>, msg: string) => void;
  };
}

function getPushStatusCode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'statusCode' in err) {
    const code = (err as { statusCode?: unknown }).statusCode;
    return typeof code === 'number' ? code : undefined;
  }
  return undefined;
}

export class PushService {
  private readonly pool: QueryExecutor;
  private readonly publicKey: string | null;
  private readonly sender?: PushSenderFn;
  private readonly logger?: PushServiceOptions['logger'];

  constructor(options: PushServiceOptions) {
    this.pool = options.pool;
    this.logger = options.logger;

    if (options.sender) {
      this.publicKey = options.vapidPublicKey ?? null;
      this.sender = options.sender;
    } else if (options.vapidPublicKey && options.vapidPrivateKey) {
      webpush.setVapidDetails(
        options.vapidSubject ?? 'mailto:admin@krikbuzz.live',
        options.vapidPublicKey,
        options.vapidPrivateKey,
      );
      this.publicKey = options.vapidPublicKey;
      this.sender = async (subscription, payload) => {
        await webpush.sendNotification(subscription, payload);
      };
    } else {
      this.publicKey = null;
      this.sender = undefined;
    }
  }

  getPublicKey(): string | null {
    return this.publicKey;
  }

  async saveSubscription(
    matchId: string,
    userId: string | null,
    subscription: PushSubscribeRequest,
  ): Promise<boolean> {
    const matchCheck = await this.pool.query<{ id: string }>(
      `SELECT id FROM matches WHERE id = $1`,
      [matchId],
    );
    if (matchCheck.rows.length === 0) {
      return false;
    }

    await this.pool.query(
      `INSERT INTO push_subscriptions (user_id, match_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint)
       DO UPDATE SET
         user_id = EXCLUDED.user_id,
         match_id = EXCLUDED.match_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth`,
      [userId, matchId, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth],
    );

    return true;
  }

  // Fire-and-forget: never blocks ball persistence or WebSocket broadcast.
  triggerWicketPush(ball: BallPayload): void {
    if (!ball.isWicket || !this.sender) {
      return;
    }
    void this.sendWicketNotifications(ball).catch((err: unknown) => {
      this.logger?.error(
        { err, matchId: ball.matchId, seq: ball.seq },
        'Async wicket push dispatch failed',
      );
    });
  }

  async sendWicketNotifications(ball: BallPayload): Promise<{ sent: number; pruned: number }> {
    if (!ball.isWicket || !this.sender) {
      return { sent: 0, pruned: 0 };
    }

    const result = await this.pool.query<StoredPushSubscription>(
      `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1`,
      [ball.matchId],
    );
    if (result.rows.length === 0) {
      return { sent: 0, pruned: 0 };
    }

    const wicketLabel = ball.wicketType ? ball.wicketType.replace(/_/g, ' ') : 'out';
    const isRunOut = (ball.wicketType ?? '').toLowerCase() === 'run_out';
    const payload = JSON.stringify({
      title: `WICKET! ${ball.batter} is ${wicketLabel}`,
      body: isRunOut
        ? `Run out in over ${ball.over - 1}.${ball.ballInOver} — Score ${ball.scoreboard.runs}/${ball.scoreboard.wickets}`
        : `${ball.bowler} strikes in over ${ball.over - 1}.${ball.ballInOver} — Score ${ball.scoreboard.runs}/${ball.scoreboard.wickets}`,
      matchId: ball.matchId,
      seq: ball.seq,
      url: '/',
    });

    const sendFn = this.sender;
    let sent = 0;
    let pruned = 0;

    await Promise.allSettled(
      result.rows.map(async (sub) => {
        try {
          await sendFn(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payload,
          );
          sent += 1;
        } catch (err) {
          const status = getPushStatusCode(err);
          if (status === 404 || status === 410) {
            await this.pool.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [
              sub.endpoint,
            ]);
            pruned += 1;
          } else {
            this.logger?.warn({ err, endpoint: sub.endpoint }, 'Failed to deliver wicket push');
          }
        }
      }),
    );

    return { sent, pruned };
  }
}
