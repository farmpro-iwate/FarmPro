import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { Router } from 'express';
import webpush from 'web-push';
import { isAllowedWebPushEndpoint } from '../pushEndpointPolicy';
import { logPushDiagnostic, pushProviderKind, type PushProviderKind } from '../pushDeliveryDiagnostics';
import { atomicWrite, lifecycleLock, runtimeRoot, safeId, strictRead, withdrawalCompletions } from '../accountLifecycle';

const router = Router();
const receiptRouter = Router();
type Account = { userId: string; farmId: string };
type ClientPushSubscription = {
  // Opt-in protocol used by the client that stores its registration binding.
  registrationVersion?: number;
  endpoint?: string; expirationTime?: number | null;
  keys?: { p256dh?: string; auth?: string };
};
type SavedSubscription = Account & {
  endpoint: string; expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
  createdAt: string; updatedAt: string; registrationNonce?: string;
};
type SubscriptionFile = { subscriptions: SavedSubscription[] };
type VapidKeys = { publicKey: string; privateKey: string };
type PushPayload = { title: string; body: string; url?: string; tag?: string };
type SendOptions = {
  userId?: string;
  endpoint?: string;
  deliveryDate?: string;
  binding?: string;
  /** Inject only from isolated tests, never from an HTTP request. */
  transport?: (subscription: SavedSubscription, payload: string, ttl: number, urgency: 'high' | 'normal') => Promise<unknown>;
};

const subscriptionsFile = 'push-subscriptions.json';
const vapidFile = 'push-vapid-keys.json';
const attemptsFile = 'push-daily-attempts.json';
type DeliveryOutcome = 'reserved' | 'provider_accepted' | 'expired_subscription' | 'rate_limited' | 'provider_rejected' | 'unknown';
type WorkerOutcome = 'shown' | 'expired' | 'binding_mismatch' | 'control_unavailable' | 'show_failed';
type AttemptOutcome = { status: DeliveryOutcome; at: string; receiptHash?: string; worker?: { status: WorkerOutcome; at: string }; providerKind?: PushProviderKind; reservationsRecorded?: number };
type Attempts = { date: string; keys: string[]; outcomes?: Record<string, AttemptOutcome>;
  history?: Array<{ date: string; outcomes: Record<string, Omit<AttemptOutcome, 'receiptHash'>> }> };
const workerOutcomes = new Set<WorkerOutcome>(['shown', 'expired', 'binding_mismatch', 'control_unavailable', 'show_failed']);
const receiptHash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

// Daily alerts must remain deliverable throughout the JST day, but never
// surface yesterday's alert. The test notification keeps its existing TTL.
export function dailyPushExpiry(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('PUSH_DATE_INVALID');
  const start = Date.parse(date + 'T00:00:00+09:00');
  if (!Number.isFinite(start)) throw new Error('PUSH_DATE_INVALID');
  return start + 86400000;
}
export function dailyPushTTL(date: string, now = Date.now()): number {
  return Math.max(0, Math.min(86400, Math.floor((dailyPushExpiry(date) - now) / 1000)));
}
function setOutcome(state: Attempts, key: string, status: DeliveryOutcome) {
  state.outcomes = { ...state.outcomes, [key]: { ...state.outcomes?.[key], status, at: new Date().toISOString() } };
}

function getAuthContext(res: any): Account {
  const user = res.locals.authUser;
  if (!safeId(user?.id) || !safeId(user?.farmId)) throw new Error('AUTH_CONTEXT_MISSING');
  return { userId: user.id, farmId: user.farmId };
}

// Always read current entitlement from the canonical store, never trust
// cached client plan or an old subscription. Do not seed demo users.
async function eligibleAccounts(root = runtimeRoot()): Promise<Set<string>> {
  const rows = await strictRead(root, 'users.json', true);
  if (rows !== undefined && !Array.isArray(rows)) throw new Error('PUSH_USER_STORE_INVALID');
  const closed = await withdrawalCompletions(root);
  const users = Array.isArray(rows) ? rows : [];
  const counts = new Map<string, number>();
  for (const row of users) if (safeId(row?.id)) counts.set(row.id, (counts.get(row.id) || 0) + 1);
  return new Set(users.filter(row =>
    safeId(row?.id) && safeId(row?.farmId) && counts.get(row.id) === 1 &&
    row.active === true && ['owner', 'member'].includes(row.role) &&
    ['standard', 'pro'].includes(row.plan) &&
    !closed.some(x => x.userId === row.id || x.farmId === row.farmId)
  ).map(row => accountKey({ userId: row.id, farmId: row.farmId })));
}
function accountKey(account: Account) { return JSON.stringify([account.farmId, account.userId]); }

async function readSubscriptions(root = runtimeRoot()): Promise<SubscriptionFile> {
  const value = await strictRead(root, subscriptionsFile, true);
  if (value === undefined) return { subscriptions: [] };
  if (!Array.isArray(value?.subscriptions)) throw new Error('PUSH_SUBSCRIPTION_STORE_INVALID');
  return value;
}
function validSubscription(item: SavedSubscription) {
  return safeId(item?.farmId) && safeId(item?.userId) &&
    // Older saved rows did not have a per-registration binding. Keep them
    // removable, but never send or report them active until renewed.
    typeof item.registrationNonce === 'string' && /^[a-f0-9]{64}$/.test(item.registrationNonce) &&
    isAllowedWebPushEndpoint(item.endpoint) &&
    typeof item.keys?.p256dh === 'string' && typeof item.keys?.auth === 'string' &&
    (!item.expirationTime || item.expirationTime > Date.now());
}
// Opaque per-registration proof, never expose the endpoint or farm ID in a notification.
// Only current registrations are eligible for a binding or delivery.
function deliveryBinding(item: SavedSubscription) {
  return crypto.createHash('sha256').update(JSON.stringify([
    item.farmId, item.userId, item.endpoint, item.keys.p256dh, item.keys.auth,
    item.updatedAt, item.registrationNonce ?? '',
  ])).digest('hex');
}
function matches(a: SavedSubscription, b: SavedSubscription) {
  return a.endpoint === b.endpoint && accountKey(a) === accountKey(b) &&
    a.updatedAt === b.updatedAt && a.registrationNonce === b.registrationNonce && a.keys?.p256dh === b.keys?.p256dh && a.keys?.auth === b.keys?.auth;
}
async function writeSubscriptions(root: string, file: SubscriptionFile) {
  // Called only under the lifecycle lock, using the latest file contents.
  const closed = await withdrawalCompletions(root);
  await fs.mkdir(root, { recursive: true });
  await atomicWrite(root, subscriptionsFile, {
    subscriptions: file.subscriptions.filter(item => !closed.some(x => x.userId === item.userId || x.farmId === item.farmId)),
  });
}

async function configureWebPush() {
  return lifecycleLock(async root => {
    let keys: VapidKeys | undefined = await strictRead(root, vapidFile, true);
    if (!keys) {
      keys = webpush.generateVAPIDKeys();
      await fs.mkdir(root, { recursive: true });
      await atomicWrite(root, vapidFile, keys);
    }
    if (!keys.publicKey || !keys.privateKey) throw new Error('PUSH_VAPID_STORE_INVALID');
    webpush.setVapidDetails('mailto:support@farmpro-app.jp', keys.publicKey, keys.privateKey);
    return keys;
  });
}

async function eligibleSubscriptions(farmId?: string, options: SendOptions = {}) {
  const [file, eligible] = await Promise.all([readSubscriptions(), eligibleAccounts()]);
  const unique = new Map<string, SavedSubscription>();
  const counts = new Map<string, number>();
  for (const item of file.subscriptions) if (typeof item?.endpoint === 'string') counts.set(item.endpoint, (counts.get(item.endpoint) || 0) + 1);
  for (const item of file.subscriptions) {
    if (!validSubscription(item) || counts.get(item.endpoint) !== 1 || !eligible.has(accountKey(item)) ||
      (farmId && item.farmId !== farmId) || (options.userId && item.userId !== options.userId) ||
      (options.endpoint && item.endpoint !== options.endpoint) ||
      (options.binding && deliveryBinding(item) !== options.binding)) continue;
    unique.set(item.endpoint, item);
  }
  return [...unique.values()];
}

export async function getSubscribedFarmIds() {
  return [...new Set((await eligibleSubscriptions()).map(item => item.farmId))];
}

// A reservation is persisted BEFORE the network request. A restart or an
// ambiguous transport failure must not resend a possibly accepted message.
// Only an explicit rate-limit rejection can be retried that day.
function attemptKey(item: SavedSubscription) {
  return crypto.createHash('sha256').update(JSON.stringify([item.farmId, item.userId, item.endpoint])).digest('hex');
}
async function readAttempts(root: string, date: string): Promise<Attempts> {
  const value = await strictRead(root, attemptsFile, true);
  if (value === undefined) return { date, keys: [] };
  if (typeof value?.date !== 'string' || !Array.isArray(value.keys) ||
    !value.keys.every((key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))) {
    throw new Error('PUSH_ATTEMPT_STORE_INVALID');
  }
  if (value.date > date) throw new Error('PUSH_CLOCK_MOVED_BACK');
  if (value.date === date) return value;
  // Retain only seven recent calendar days of status, never receipt credentials.
  const cutoff = new Date(dailyPushExpiry(date) - 7 * 86400000).toISOString().slice(0, 10);
  const previous = Object.fromEntries(Object.entries(value.outcomes || {}).map(([key, outcome]) => {
    const { receiptHash: _discard, ...rest } = outcome as AttemptOutcome;
    return [key, rest];
  }));
  const history = [...(Array.isArray(value.history) ? value.history : []), { date: value.date, outcomes: previous }]
    .filter(entry => entry.date >= cutoff && entry.date < date).slice(-7);
  return { date, keys: [], history };
}
async function reserveCurrentSubscription(item: SavedSubscription, date?: string, token?: string) {
  return lifecycleLock(async root => {
    const [file, eligible] = await Promise.all([readSubscriptions(root), eligibleAccounts(root)]);
    // Do not send to a device removed or reassigned while the check ran.
    const current = file.subscriptions.filter(row => row?.endpoint === item.endpoint);
    if (!eligible.has(accountKey(item)) || current.length !== 1 || !validSubscription(current[0]) || !matches(item, current[0])) return false;
    if (!date) return true;
    const state = await readAttempts(root, date);
    const key = attemptKey(item);
    if (state.keys.includes(key)) return false;
    state.keys.push(key);
    const previousCount = state.outcomes?.[key]?.reservationsRecorded;
    const reservationsRecorded = typeof previousCount === 'number' && Number.isSafeInteger(previousCount) && previousCount > 0 ? previousCount + 1 : 1;
    setOutcome(state, key, 'reserved');
    if (token) state.outcomes![key] = { status: 'reserved', at: new Date().toISOString(), receiptHash: receiptHash(token) };
    // Count only new reservations. Legacy rows without counts do not invent prior attempts.
    state.outcomes![key] = { ...state.outcomes![key], providerKind: pushProviderKind(item.endpoint), reservationsRecorded };
    await fs.mkdir(root, { recursive: true });
    await atomicWrite(root, attemptsFile, state);
    logPushDiagnostic(state);
    return true;
  });
}
async function recordDailyOutcome(item: SavedSubscription, date: string, status: DeliveryOutcome) {
  await lifecycleLock(async root => {
    const state = await readAttempts(root, date);
    const key = attemptKey(item);
    if (!state.keys.includes(key)) return;
    setOutcome(state, key, status);
    // An explicit 429 is the only safe same-day retry. Keep its outcome
    // atomic with releasing the reservation.
    if (status === 'rate_limited') state.keys = state.keys.filter(k => k !== key);
    await atomicWrite(root, attemptsFile, state);
    logPushDiagnostic(state);
  });
}
async function removeExpiredSubscription(item: SavedSubscription) {
  await lifecycleLock(async root => {
    const file = await readSubscriptions(root);
    await writeSubscriptions(root, {
      subscriptions: file.subscriptions.filter(row => !matches(item, row)),
    });
  });
}

export async function sendPushToFarm(farmId: string, input: PushPayload, options: SendOptions = {}) {
  const targets = await eligibleSubscriptions(farmId, options);
  if (targets.length === 0) return { sent: 0, missing: true, pending: false, failed: 0 };
  if (!options.transport) await configureWebPush();
  const transport = options.transport || ((item, payload, ttl, urgency) => webpush.sendNotification({
    endpoint: item.endpoint, keys: item.keys,
  }, payload, { TTL: ttl, timeout: 15000, urgency }));
  let sent = 0, failed = 0, pending = false;
  for (const item of targets) {
    if (options.deliveryDate && dailyPushTTL(options.deliveryDate) === 0) break;
    const receiptToken = options.deliveryDate ? crypto.randomBytes(32).toString('hex') : undefined;
    if (!await reserveCurrentSubscription(item, options.deliveryDate, receiptToken)) continue;
    const ttl = options.deliveryDate ? dailyPushTTL(options.deliveryDate) : 3600;
    let outcome: DeliveryOutcome = 'unknown';
    if (ttl === 0) continue; // Day ended while reserving; do not dispatch yesterday's alert.
    try {
      const payload = JSON.stringify({
        title: input.title, body: input.body,
        url: input.url || '/alerts', tag: input.tag || 'farmpro-alert-summary',
        deliveryBinding: deliveryBinding(item),
        ...(options.deliveryDate ? { expiresAt: dailyPushExpiry(options.deliveryDate), receiptToken } : {}),
      });
      await transport(item, payload, ttl, options.deliveryDate ? 'high' : 'normal');
      sent += 1;
      outcome = 'provider_accepted';
    } catch (error: any) {
      const status = error?.statusCode;
      if (status === 404 || status === 410) {
        outcome = 'expired_subscription';
        await removeExpiredSubscription(item);
      } else {
        failed += 1;
        // 429 means the push service explicitly rejected the request.
        // Do not retry timeouts/unknown responses: they may have delivered.
        if (status === 429 && options.deliveryDate) {
          outcome = 'rate_limited';
          pending = true;
        } else if (Number.isInteger(status) && status >= 400 && status < 500) {
          outcome = 'provider_rejected';
        }
        console.warn('FarmPro push: device delivery failed', Number.isInteger(status) ? status : 'unknown');
      }
    } finally {
      if (options.deliveryDate) await recordDailyOutcome(item, options.deliveryDate, outcome);
    }
  }
  return { sent, missing: false, pending, failed };
}

// The worker has no foreground bearer token. This one-use random capability
// authorizes only one status for one reserved daily attempt, never account
// access or a new push. The raw token is not persisted or logged.
receiptRouter.post('/', async (req, res) => {
  const { token, status } = req.body || {};
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || !workerOutcomes.has(status)) {
    res.sendStatus(400); return;
  }
  try {
    const hash = receiptHash(token);
    // Ignore guesses before taking the global account lifecycle lock.
    const snapshot = await strictRead(runtimeRoot(), attemptsFile, true) as Attempts | undefined;
    if (!snapshot?.outcomes || !Object.values(snapshot.outcomes).some(row => row.receiptHash === hash && !row.worker)) {
      res.sendStatus(204); return;
    }
    await lifecycleLock(async root => {
      const state = await strictRead(root, attemptsFile, true) as Attempts | undefined;
      if (!state?.outcomes || Date.now() >= dailyPushExpiry(state.date)) return;
      const entry = Object.entries(state.outcomes).find(([, row]) => row.receiptHash === hash);
      if (!entry) return;
      const [key, row] = entry;
      if (!state.keys.includes(key) || row.worker) return;
      state.outcomes[key] = { ...row, worker: { status, at: new Date().toISOString() } };
      await atomicWrite(root, attemptsFile, state);
      logPushDiagnostic(state);
    });
    // No existence oracle for a guessed/replayed token.
    res.sendStatus(204);
  } catch { res.sendStatus(503); }
});
const paidMessage = '端末への自動通知はStandard・Proプランで利用できます';
async function hasEntitlement(account: Account) {
  return (await eligibleAccounts()).has(accountKey(account));
}

router.get('/vapid-public-key', async (_req, res) => {
  try {
    if (!await hasEntitlement(getAuthContext(res))) {
      res.status(403).json({ message: paidMessage }); return;
    }
    const keys = await configureWebPush();
    res.set('Cache-Control', 'no-store').json({ publicKey: keys.publicKey });
  } catch {
    res.status(500).json({ message: '通知設定の準備に失敗しました' });
  }
});

router.post('/subscribe', async (req, res) => {
  try {
    const account = getAuthContext(res);
    if (!await hasEntitlement(account)) {
      res.status(403).json({ message: paidMessage }); return;
    }
    const subscription = req.body as ClientPushSubscription;
    if (subscription?.registrationVersion !== 2) {
      res.status(409).json({ message: 'FarmProを最新版に更新して、端末通知を有効にしてください' }); return;
    }
    const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint : '';
    const p256dh = typeof subscription?.keys?.p256dh === 'string' ? subscription.keys.p256dh.trim() : '';
    const auth = typeof subscription?.keys?.auth === 'string' ? subscription.keys.auth.trim() : '';
    if (!isAllowedWebPushEndpoint(endpoint)) {
      res.status(400).json({ message: 'このブラウザーの通知送信先には対応していません' }); return;
    }
    if (!p256dh || !auth ||
      p256dh.length > 1024 || auth.length > 1024) {
      res.status(400).json({ message: '通知購読情報が不足しています' }); return;
    }
    const saved = await lifecycleLock(async root => {
      if (!(await eligibleAccounts(root)).has(accountKey(account))) return false;
      const file = await readSubscriptions(root);
      const now = new Date().toISOString();
      const previous = file.subscriptions.find(item => item.endpoint === endpoint);
      const next: SavedSubscription = {
        ...account, endpoint, expirationTime: subscription.expirationTime ?? null,
        keys: { p256dh, auth }, createdAt: previous?.createdAt || now, updatedAt: now,
        registrationNonce: crypto.randomBytes(32).toString('hex'),
      };
      // A device may be reassigned via an authenticated registration. Keep
      // one endpoint only, never write a stale snapshot over another device.
      await writeSubscriptions(root, {
        subscriptions: [...file.subscriptions.filter(item => item.endpoint !== endpoint), next],
      });
      return deliveryBinding(next);
    });
    if (!saved) { res.status(403).json({ message: paidMessage }); return; }
    res.set('Cache-Control', 'no-store').json({ subscribed: true, deliveryBinding: saved });
  } catch {
    res.status(500).json({ message: '通知購読の保存に失敗しました' });
  }
});

// Authenticated and idempotent. Never remove a different account's
// subscription even if the same browser endpoint was reassigned later.
export async function unsubscribePushForAccount(account: Account, endpoint: string) {
  return lifecycleLock(async root => {
    const file = await readSubscriptions(root);
    const subscriptions = file.subscriptions.filter(item =>
      item.endpoint !== endpoint || accountKey(item) !== accountKey(account));
    if (subscriptions.length !== file.subscriptions.length) await writeSubscriptions(root, { subscriptions });
  });
}
// Legacy unsupported rows must still be removable by their authenticated owner.
// This syntax-only predicate is never used to authorize outbound requests.
function validEndpoint(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\//.test(value) && value.length <= 4096;
}
router.post('/unsubscribe', async (req, res) => {
  try {
    const account = getAuthContext(res);
    if (!validEndpoint(req.body?.endpoint)) {
      res.status(400).json({ message: '通知購読情報が不足しています' }); return;
    }
    // Also allowed after downgrade to Free; stopping never requires payment.
    await unsubscribePushForAccount(account, req.body.endpoint);
    res.json({ unsubscribed: true });
  } catch {
    res.status(500).json({ message: '通知購読の解除に失敗しました' });
  }
});
router.post('/status', async (req, res) => {
  try {
    const account = getAuthContext(res);
    if (!validEndpoint(req.body?.endpoint)) {
      res.status(400).json({ message: '通知購読情報が不足しています' }); return;
    }
    const rows = await eligibleSubscriptions(account.farmId, { userId: account.userId, endpoint: req.body.endpoint });
    res.set('Cache-Control', 'no-store').json(rows.length === 1
      ? { subscribed: true, deliveryBinding: deliveryBinding(rows[0]) }
      : { subscribed: false });
  } catch {
    res.status(500).json({ message: '通知購読の状態を確認できません' });
  }
});

router.post('/test', async (req, res) => {
  try {
    const account = getAuthContext(res);
    if (!await hasEntitlement(account)) { res.status(403).json({ message: paidMessage }); return; }
    if (!isAllowedWebPushEndpoint(req.body?.endpoint)) {
      res.status(400).json({ message: 'このブラウザーの通知送信先には対応していません' }); return;
    }
    const endpoint = req.body.endpoint;
    const rows = await eligibleSubscriptions(account.farmId, { userId: account.userId, endpoint });
    if (rows.length !== 1) {
      res.status(404).json({ message: 'この端末のプッシュ通知登録がありません' }); return;
    }
    // A delayed test must not target a later registration of the same endpoint.
    const options = { userId: account.userId, endpoint, binding: deliveryBinding(rows[0]) };
    const send = async () => {
      if (!await hasEntitlement(account)) return { sent: 0, missing: true };
      return sendPushToFarm(account.farmId, {
        title: 'FarmPro テスト通知',
        body: 'FarmProを閉じていても受け取れるプッシュ通知のテストです。',
        url: '/alerts', tag: 'farmpro-server-push-test',
      }, options);
    };
    const requestedDelay = Number(req.body?.delaySeconds ?? 0);
    const delaySeconds = Number.isFinite(requestedDelay) ? Math.min(30, Math.max(0, Math.round(requestedDelay))) : 0;
    if (delaySeconds > 0) {
      setTimeout(() => void send().catch(() => console.error('FarmPro push: delayed test send failed')), delaySeconds * 1000);
      res.json({ scheduled: true, delaySeconds }); return;
    }
    const result = await send();
    if (result.missing) { res.status(404).json({ message: 'この端末のプッシュ通知登録がありません' }); return; }
    if (!result.sent) { res.status(502).json({ message: 'テスト通知の配信を確認できませんでした' }); return; }
    res.json({ sent: result.sent });
  } catch {
    res.status(500).json({ message: 'テスト通知の送信に失敗しました' });
  }
});
export { router as pushNotificationsRouter, receiptRouter as pushDeliveryReceiptRouter };


