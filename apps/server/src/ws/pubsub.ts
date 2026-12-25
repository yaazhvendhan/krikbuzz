import type { Redis } from 'ioredis';

export const MATCH_CHANNEL_PREFIX = 'match:';
export const MATCH_CHANNEL_PATTERN = 'match:*';

export function matchChannel(matchId: string): string {
  return `${MATCH_CHANNEL_PREFIX}${matchId}`;
}

export function extractMatchIdFromChannel(channel: string): string | null {
  if (!channel.startsWith(MATCH_CHANNEL_PREFIX)) {
    return null;
  }
  const matchId = channel.slice(MATCH_CHANNEL_PREFIX.length);
  return matchId.length > 0 ? matchId : null;
}

export type PubSubMessageHandler = (channel: string, message: string) => void;

export interface WsPubSub {
  publish(channel: string, message: string): Promise<void>;
  psubscribe(pattern: string, handler: PubSubMessageHandler): Promise<void>;
  close(): Promise<void>;
}

export function createRedisPubSub(pubClient: Redis, subClient: Redis): WsPubSub {
  const listeners = new Map<string, Set<PubSubMessageHandler>>();
  let listenerAttached = false;

  const onPatternMessage = (pattern: string, channel: string, message: string): void => {
    const handlers = listeners.get(pattern);
    if (!handlers) {
      return;
    }
    for (const handler of handlers) {
      handler(channel, message);
    }
  };

  return {
    async publish(channel: string, message: string): Promise<void> {
      await pubClient.publish(channel, message);
    },

    async psubscribe(pattern: string, handler: PubSubMessageHandler): Promise<void> {
      if (!listenerAttached) {
        subClient.on('pmessage', onPatternMessage);
        listenerAttached = true;
      }

      let handlers = listeners.get(pattern);
      const isNewPattern = !handlers;
      if (!handlers) {
        handlers = new Set();
        listeners.set(pattern, handlers);
      }
      handlers.add(handler);

      if (isNewPattern) {
        await subClient.psubscribe(pattern);
      }
    },

    async close(): Promise<void> {
      const patterns = Array.from(listeners.keys());
      listeners.clear();
      if (listenerAttached) {
        subClient.off('pmessage', onPatternMessage);
        listenerAttached = false;
      }
      if (patterns.length > 0) {
        await subClient.punsubscribe(...patterns);
      }
    },
  };
}
