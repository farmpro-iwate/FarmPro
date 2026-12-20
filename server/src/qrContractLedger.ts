import fs from 'node:fs/promises';
import { currentFarmId, runWithFarm } from './farmContext';
import { dataPath, writeJson } from './jsonStore';
import type { QrContractState, QrSubscriptionUpdate } from './qrSubscriptionLifecycle';
import { transitionQrSubscription } from './qrSubscriptionLifecycle';
import type { VerifiedQrSubscription } from './qrStripeSubscriptionVerification';

/**
 * Farm-scoped durable QR subscription ledger. NEVER callable from an HTTP
 * user route. Inputs must be verified against Stripe by the future webhook.
 * Stripe webhook wiring and charging are intentionally not enabled here.
 */
type StripeQrContract = {
  version: 1;
  farmId: string;
  status: 'active' | 'inactive';
  paymentSource: 'stripe';
  providerContractId: string;
  expiresAt: string | null;
  qrLifecycle: QrContractState;
};
type BankQrContract = {
  version: 1;
  farmId: string;
  status: 'active' | 'inactive';
  paymentSource: 'bank-confirmed';
  providerContractId: string;
  expiresAt: string;
};

export const QR_CONTRACT_FILE = 'qr-addon-contract.json';
const FILE = QR_CONTRACT_FILE;
const queues = new Map<string, Promise<void>>();

export function validStripeLedger(raw: unknown, farmId: string): raw is StripeQrContract {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Partial<StripeQrContract>;
  const s = r.qrLifecycle;
  return r.version === 1 && r.farmId === farmId &&
    r.paymentSource === 'stripe' &&
    (r.status === 'active' || r.status === 'inactive') &&
    typeof r.providerContractId === 'string' &&
    /^sub_[A-Za-z0-9]+$/.test(r.providerContractId) &&
    ((r.status === 'inactive' && r.expiresAt === null) ||
      (typeof r.expiresAt === 'string' && Number.isFinite(Date.parse(r.expiresAt)))) &&
    !!s && s.farmId === farmId &&
    s.subscriptionId === r.providerContractId &&
    s.expiresAt === r.expiresAt &&
    s.status === r.status &&
    typeof s.userId === 'string' &&
    /^[0-9a-fA-F-]{36}$/.test(s.userId) &&
    typeof s.endsAtPeriodEnd === 'boolean' &&
    Number.isSafeInteger(s.lastEventCreated) && s.lastEventCreated > 0 &&
    typeof s.lastEventId === 'string' &&
    /^evt_[A-Za-z0-9]+$/.test(s.lastEventId);
}
function validBankLedger(raw: unknown, farmId: string): raw is BankQrContract {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Partial<BankQrContract>;
  return r.version === 1 && r.farmId === farmId &&
    r.paymentSource === 'bank-confirmed' &&
    (r.status === 'active' || r.status === 'inactive') &&
    typeof r.providerContractId === 'string' && r.providerContractId.length > 0 &&
    typeof r.expiresAt === 'string' && Number.isFinite(Date.parse(r.expiresAt));
}

/**
 * Serialize concurrent writes within this server process, keeping the event
 * cursor and the entitlement in ONE atomic JSON file. Multi-instance delivery
 * will require a shared database transaction before launch.
 */
export async function inFarmQueue<T>(farmId: string, operation: () => Promise<T>): Promise<T> {
  const previous = queues.get(farmId) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  const tail = previous.catch(() => {}).then(() => current);
  queues.set(farmId, tail);
  await previous.catch(() => {});
  try { return await operation(); }
  finally {
    release();
    if (queues.get(farmId) === tail) queues.delete(farmId);
  }
}

/** Strict read, no initialization or legacy migration. A JSON null is malformed,
 * not evidence that an application or contract may be silently overwritten. */
export async function readQrLedger(): Promise<unknown | undefined> {
  if (!currentFarmId()) throw new Error('QR_FARM_REQUIRED');
  const target = dataPath(FILE);
  try {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw new Error('QR_LEDGER_INVALID');
    return JSON.parse(await fs.readFile(target,'utf8')) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export type QrLedgerUpdateOutcome = 'applied' | 'duplicate' | 'rejected';

/**
 * Future webhook-only entrypoint. Does not touch Standard/Pro plan records.
 * Never silently replace another Stripe subscription or a bank contract.
 */
export async function recordVerifiedQrSubscription(
  update: QrSubscriptionUpdate,
  verified: Omit<VerifiedQrSubscription, 'currentPeriodEnd'> & { currentPeriodEnd: number | null },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<QrLedgerUpdateOutcome> {
  const farmId = currentFarmId();
  if (!farmId || farmId !== verified.farmId || update.farmId !== farmId) return 'rejected';
  return inFarmQueue(farmId, () => runWithFarm(farmId, async () => {
    const raw = await readQrLedger();
    if (raw !== undefined && !validStripeLedger(raw, farmId)) {
      // Do not take over a bank-confirmed contract or malformed ledger.
      if (validBankLedger(raw, farmId)) return 'rejected';
      return 'rejected';
    }
    const current = raw as StripeQrContract | undefined;
    const prior = current?.qrLifecycle || null;
    const next = transitionQrSubscription(prior, update, verified, nowSeconds);
    if (!next) return 'rejected';
    if (next === prior) return 'duplicate';
    const record: StripeQrContract = {
      version: 1, farmId, paymentSource: 'stripe',
      providerContractId: verified.subscriptionId,
      expiresAt: next.expiresAt, status: next.status,
      qrLifecycle: next,
    };
    await writeJson(FILE, record);
    return 'applied';
  }));
}
