import { pushSubscribeResponseSchema, vapidPublicKeyResponseSchema } from '@krikbuzz/shared';

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export type EnablePushResult =
  | { status: 'enabled' }
  | { status: 'unsupported'; message: string }
  | { status: 'unconfigured'; message: string }
  | { status: 'denied'; message: string }
  | { status: 'error'; message: string };

export async function enableWicketPushAlerts(
  matchId: string,
  token: string | null,
): Promise<EnablePushResult> {
  if (!isPushSupported()) {
    return {
      status: 'unsupported',
      message: 'Web Push notifications are not supported in this browser.',
    };
  }

  try {
    const keyRes = await fetch('/api/push/vapid-public-key');
    if (!keyRes.ok) {
      return { status: 'error', message: 'Failed to load push notification configuration.' };
    }
    const { publicKey } = vapidPublicKeyResponseSchema.parse(await keyRes.json());
    if (!publicKey) {
      return {
        status: 'unconfigured',
        message: 'Wicket push alerts are not configured on this server yet.',
      };
    }

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return {
        status: 'denied',
        message: 'Notification permission was denied in your browser settings.',
      };
    }

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

    const json = subscription.toJSON();
    const p256dh = json.keys?.['p256dh'];
    const auth = json.keys?.['auth'];
    if (!json.endpoint || !p256dh || !auth) {
      return { status: 'error', message: 'Browser returned an incomplete push subscription.' };
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const subRes = await fetch(`/api/matches/${encodeURIComponent(matchId)}/push-subscribe`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        endpoint: json.endpoint,
        keys: { p256dh, auth },
      }),
    });

    if (!subRes.ok) {
      return { status: 'error', message: 'Could not save wicket alert subscription.' };
    }

    pushSubscribeResponseSchema.parse(await subRes.json());
    return { status: 'enabled' };
  } catch {
    return { status: 'error', message: 'Unable to enable wicket alerts. Please try again.' };
  }
}
