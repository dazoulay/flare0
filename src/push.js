// Push notifications to the browsers that asked for them, by the Web Push standard (RFC 8030),
// with the message encrypted for each browser (RFC 8291) and this server identified by its own
// key pair (VAPID, RFC 8292). Written against node:crypto so it needs nothing installed.

import { createCipheriv, createECDH, createPrivateKey, createSign, hkdfSync, randomBytes } from 'node:crypto';
import { HttpError } from './util.js';

const KEYS = 'push_keys';
const DEVICES = 'push_devices';
const MAX_DEVICES = 20;
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const raw = (text) => Buffer.from(String(text), 'base64url');

// The body a push service passes on to the browser, readable only by that browser.
export function encrypt(message, { p256dh, auth }) {
  const browserKey = raw(p256dh);
  const ours = createECDH('prime256v1');
  const ourKey = ours.generateKeys();
  const shared = ours.computeSecret(browserKey);
  const salt = randomBytes(16);
  const ikm = Buffer.from(hkdfSync('sha256', shared, raw(auth), Buffer.concat([Buffer.from('WebPush: info\0'), browserKey, ourKey]), 32));
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  // 0x02 marks the end of the only record.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(message), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head);
  head.writeUInt32BE(4096, 16);
  head.writeUInt8(ourKey.length, 20);
  return Buffer.concat([head, ourKey, sealed]);
}

export class Push {
  constructor({ store, fetch = globalThis.fetch, contact = 'https://flare0.app', log = () => {} }) {
    this.store = store;
    this.fetch = fetch;
    this.contact = contact;
    this.log = log;
  }

  // This server's key pair, made once and kept: browsers tie their subscription to the public half.
  #keys() {
    const saved = this.store.getSetting(KEYS);
    if (saved) return JSON.parse(saved);
    const pair = createECDH('prime256v1');
    const keys = { publicKey: b64(pair.generateKeys()), privateKey: b64(pair.getPrivateKey()) };
    this.store.setSetting(KEYS, JSON.stringify(keys));
    return keys;
  }

  #devices() {
    return JSON.parse(this.store.getSetting(DEVICES) ?? '[]');
  }

  status(endpoint = null) {
    const devices = this.#devices();
    return { key: this.#keys().publicKey, devices: devices.length, subscribed: !!endpoint && devices.some((device) => device.endpoint === endpoint) };
  }

  subscribe(subscription) {
    const { endpoint, keys } = subscription ?? {};
    let url;
    try {
      url = new URL(endpoint);
    } catch {}
    if (url?.protocol !== 'https:' || !keys?.p256dh || !keys?.auth) throw new HttpError(400, 'That is not a push subscription');
    const devices = this.#devices().filter((device) => device.endpoint !== endpoint);
    devices.push({ endpoint, keys: { p256dh: String(keys.p256dh), auth: String(keys.auth) }, added: new Date().toISOString() });
    this.store.setSetting(DEVICES, JSON.stringify(devices.slice(-MAX_DEVICES)));
    return this.status(endpoint);
  }

  unsubscribe(endpoint) {
    this.store.setSetting(DEVICES, JSON.stringify(this.#devices().filter((device) => device.endpoint !== endpoint)));
    return this.status(endpoint);
  }

  // The signed note that tells a push service which server is sending.
  #authorization(endpoint) {
    const { publicKey, privateKey } = this.#keys();
    const point = raw(publicKey);
    const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: privateKey, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) } });
    const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: this.contact };
    const unsigned = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify(claims))}`;
    const signature = createSign('SHA256').update(unsigned).sign({ key, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${unsigned}.${b64(signature)}, k=${publicKey}`;
  }

  // Sends { title, body, url, tag } to every device. Never throws: a notification that does not
  // arrive must not break the work it was about. Returns how many were accepted.
  async send(message) {
    const text = JSON.stringify(message);
    let sent = 0;
    const gone = [];
    await Promise.all(
      this.#devices().map(async (device) => {
        try {
          const res = await this.fetch(device.endpoint, {
            method: 'POST',
            headers: { Authorization: this.#authorization(device.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
            body: encrypt(text, device.keys),
            signal: AbortSignal.timeout(15_000),
          });
          if (res.ok) sent++;
          // The browser has dropped this subscription, so there is nobody to send to any more.
          else if (res.status === 404 || res.status === 410) gone.push(device.endpoint);
          else this.log(`Push refused (${res.status}) by ${new URL(device.endpoint).host}`);
        } catch (err) {
          this.log(`Push failed: ${err.message}`);
        }
      }),
    );
    if (gone.length) this.store.setSetting(DEVICES, JSON.stringify(this.#devices().filter((device) => !gone.includes(device.endpoint))));
    return sent;
  }
}
