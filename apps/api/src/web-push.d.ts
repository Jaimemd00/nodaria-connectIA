// web-push 4 es ESM y no trae tipos; declaramos solo lo que usamos.
declare module 'web-push' {
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' },
  ): Promise<{ statusCode: number }>;
}
