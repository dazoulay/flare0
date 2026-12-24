// Notifications on this device: asking the browser for them, and telling the server where to send.

import { api } from './api.js';

// Why notifications cannot be offered here, in words for the person holding the device; null when they can.
export function obstacle() {
  if (!window.isSecureContext) return 'Notifications need the secure (https) address of flare0.';
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return null;
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return apple ? 'On an iPhone or iPad, add flare0 to your Home Screen first (Share, then Add to Home Screen) and open it from there.' : 'This browser cannot show notifications.';
}

const worker = () => navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready);
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));

// Loaded with every page so a notification can be shown, and tapped, while flare0 is closed.
export const startWorker = () => (obstacle() ? null : worker().catch(() => null));

export async function isOn() {
  if (obstacle() || Notification.permission !== 'granted') return false;
  return !!(await (await worker()).pushManager.getSubscription());
}

export async function turnOn() {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for flare0 on this device. Allow them in its settings, then try again.');
  const { key } = await api('GET', '/push');
  const manager = (await worker()).pushManager;
  const subscribe = () => manager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  // A subscription left over from another flare0 server cannot be reused, so it is replaced.
  const subscription = await subscribe().catch(async () => ((await manager.getSubscription())?.unsubscribe(), subscribe()));
  await api('POST', '/push', { subscription: subscription.toJSON() });
}

export async function turnOff() {
  const subscription = await (await worker()).pushManager.getSubscription();
  if (!subscription) return;
  await api('DELETE', '/push', { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}
