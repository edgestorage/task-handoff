import { requireOptionalNativeModule } from 'expo';
import * as Crypto from 'expo-crypto';
import { PermissionsAndroid, Platform } from 'react-native';
import nacl from 'tweetnacl';
import { z } from 'zod';
import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import { ActivityGrantSchema, activityRegistrationInput, activityRevocationInput,
  NotificationGrantSchema, notificationGrantInput, notificationRegistrationInput, type NotificationGrant } from '@task-handoff/cloud-contracts/mobile';
import { ActivityScopeSchema, notificationDeviceInput, type ActivityScope, type NotificationDeviceRequest } from '@task-handoff/protocol/node-notifications';
import type { MobileControlPlaneProfile } from '../control-plane/profile';
import { mobileCloudDiscovery } from '../cloud-discovery';
import { defaultCloudFetch } from '../cloud-discovery/transport';
import { diagnosticLog } from '../observability/diagnostic-logs';
import { ExpoSecureValueStore } from '../platform/secure-storage';

export type OpenedNotification = { senderPublicKey: string; grantRevision: string; instanceId: string; sessionId: string; id: string };
type NativePush = {
  setActivityDiagnostics?(enabled: boolean): void;
  activityRegistration?(reuse: boolean): Promise<{ token: string; tokenKey: string; previewX?: string; previewY?: string } | null>;
  configureActivity?(grant: string | null): Promise<void>;
  configured: boolean;
  token(): Promise<string>;
  generateKey(alias: string): Promise<NotificationGrant['encryptionKey']>;
  configure(alias: string, grant: string, preview: boolean): Promise<void>;
  remove(alias: string, sender: string): Promise<void>;
  test(message: string, sound: boolean): Promise<void>;
  takeOpened(): Promise<OpenedNotification | null>;
  tokenVersion(): Promise<string | null>;
  claim(identity: string): Promise<boolean>;
  presented(identity: string): Promise<boolean>;
  addListener(event: 'opened' | 'tokenChanged' | 'activityChanged', listener: () => void): { remove(): void };
};
export const nativePush = requireOptionalNativeModule<NativePush>('TaskHandoffNotifications');
const store = new ExpoSecureValueStore('taskhandoff.notifications');
const subscription = z.object({
  nodeId: z.string().min(1).optional(), cloud: z.boolean().optional(), profile: z.string().min(1), alias: z.string().min(1), origin: z.url(),
  grant: NotificationGrantSchema, preview: z.boolean(), sound: z.boolean(), sequence: z.int().positive(),
  tokenVersion: z.string().optional(),
});
export type Subscription = z.infer<typeof subscription>;
const listeners = new Set<() => void>();
let serialized: Promise<unknown> = Promise.resolve();

function exclusive<Result>(operation: () => Promise<Result>) {
  const result = serialized.then(operation, operation);
  serialized = result.catch(() => undefined);
  return result;
}

export function watchSubscriptions(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function profileKey(profile: MobileControlPlaneProfile) {
  const { identity, access } = profile;
  return JSON.stringify([identity.controlPlaneId, identity.publicKeyFingerprint, access.kind,
    access.kind === 'direct' ? access.secureSessionKey : access.accountSession.id]);
}

async function all() {
  const raw = await store.get('subscriptions');
  if (!raw) return [];
  const entries = z.array(z.unknown()).parse(JSON.parse(raw));
  return entries.flatMap((entry) => {
    const result = subscription.safeParse(entry);
    return result.success ? [result.data] : [];
  });
}

async function save(entries: Subscription[], notify = true) {
  await store.set('subscriptions', JSON.stringify(entries));
  if (notify) for (const listener of listeners) listener();
}

export async function subscriptions(profile: MobileControlPlaneProfile) {
  if (!nativePush?.configured) return [];
  return (await all()).filter((item) => !item.nodeId && item.profile === profileKey(profile) && Date.parse(item.grant.expiresAt) > Date.now());
}

export async function originatingSubscription(opened: OpenedNotification, profiles: readonly MobileControlPlaneProfile[]) {
  const item = (await all()).find(({ grant, nodeId }) => !nodeId && grant.senderPublicKey === opened.senderPublicKey
    && String(grant.grantRevision) === opened.grantRevision && Date.parse(grant.expiresAt) > Date.now());
  if (!item) return;
  const profile = profiles.find((candidate) => profileKey(candidate) === item.profile);
  if (profile) return { item, profile };
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function signer() {
  const raw = await store.get('identity');
  const seed = raw ? Uint8Array.from(atob(raw), (char) => char.charCodeAt(0)) : Crypto.getRandomBytes(32);
  if (!raw) await store.set('identity', btoa(String.fromCharCode(...seed)));
  const pair = nacl.sign.keyPair.fromSeed(seed);
  return { installationId: encode(pair.publicKey), sign: (value: string) => encode(nacl.sign.detached(new TextEncoder().encode(value), pair.secretKey)) };
}

async function gateway(origin: string, action: 'register' | 'revoke' | 'activity/register' | 'activity/revoke', body: object) {
  const url = new URL(origin);
  if (url.origin !== origin || url.protocol !== 'https:' || !mobileCloudDiscovery.isTrustedOrigin(origin)) throw new Error('Untrusted push origin');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await defaultCloudFetch(`${origin}/api/v1/notifications/${action}`, {
      credentials: 'omit', redirect: 'error', method: 'POST', signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('Push gateway unavailable');
    z.object({ data: z.object({ status: z.literal(action.endsWith('register') ? 'pending' : 'revoked') }) }).parse(await response.json());
  } finally { clearTimeout(timer); }
}

const revocation = subscription.pick({ grant: true, origin: true });

async function unregister(item: z.infer<typeof revocation>) {
  const { grant, origin } = item;
  const key = await signer();
  if (grant.installationId !== key.installationId) return;
  await gateway(origin, 'revoke', { ...grant, signature: key.sign(notificationGrantInput('revoke', grant)) });
}

async function flushRevocations(removed: Subscription[] = []) {
  const raw = await store.get('revocations');
  if (!raw && !removed.length) return;
  const pending = z.array(revocation).parse([...(raw ? JSON.parse(raw) : []), ...removed])
    .filter(({ grant }) => Date.parse(grant.expiresAt) > Date.now());
  if (removed.length) await store.set('revocations', JSON.stringify(pending));
  const results = await Promise.allSettled(pending.map(unregister));
  await store.set('revocations', JSON.stringify(pending.filter((_, index) => results[index].status === 'rejected')));
}

export function retryNotificationRevocations() {
  return exclusive(async () => { await flushRevocations(); await flushActivityRevocations(); });
}

async function retire(entries: Subscription[], remove: (entry: Subscription) => boolean, api?: ControlPlaneClient) {
  const removed = entries.filter(remove);
  if (!removed.length) return;
  for (const item of removed) await nativePush?.remove(item.alias, item.grant.senderPublicKey);
  await save(entries.filter((entry) => !removed.includes(entry)));
  if (api) {
    const key = await signer();
    for (const { grant, nodeId, sequence } of removed) {
      if (nodeId || grant.installationId !== key.installationId) continue;
      const proof = { action: 'revoke' as const, installationId: key.installationId, grantRevision: grant.grantRevision, sequence: sequence + 1 };
      void api.aiSessions.notificationDevice({ scope: 'control-plane', device: {
        ...proof, signature: key.sign(notificationDeviceInput(grant.senderPublicKey, proof)),
      } }).catch(() => undefined);
    }
  }
  await flushRevocations(removed);
}

export function selectNotificationProfile(profile: MobileControlPlaneProfile) {
  return exclusive(async () => {
    const activity = await savedActivity();
    if (activity && activity.profile !== profileKey(profile)) await retireActivity(activity);
    await retire(await all(), (entry) => !!entry.nodeId || entry.profile !== profileKey(profile));
  });
}

function preferenceKey(profile: MobileControlPlaneProfile) {
  return 'preference.' + profile.identity.publicKeyFingerprint.replace(/[^A-Za-z0-9_.-]/g, '_');
}

export function removeSubscriptions(profile?: MobileControlPlaneProfile, disable = false, api?: ControlPlaneClient) {
  if (!nativePush?.configured) return Promise.resolve();
  return exclusive(async () => {
    if (profile && disable) await store.set(preferenceKey(profile), 'off');
    const activity = await savedActivity();
    if (!disable && activity && (profile ? activity.profile === profileKey(profile) : activity.cloud)) await retireActivity(activity, api);
    await retire(await all(), (entry) => profile ? entry.profile === profileKey(profile) : !!entry.cloud || entry.grant.mode === 'account', api);
  });
}

const activitySchema = z.object({ profile: z.string(), cloud: z.boolean(), origin: z.url(), grant: ActivityGrantSchema,
  activated: z.literal(true).optional(),
  target: ActivityScopeSchema, language: z.enum(['zh', 'en']), tokenKey: z.string(), previewX: z.string().optional() });
type ActivityEntry = z.infer<typeof activitySchema>;

async function savedActivity() {
  const raw = await store.get('activity');
  return raw ? activitySchema.safeParse(JSON.parse(raw)).data : undefined;
}

async function flushActivityRevocations(entry?: ActivityEntry) {
  const raw = await store.get('activityRevocations');
  if (!raw && !entry) return;
  const queue = z.array(activitySchema.pick({ grant: true, origin: true })).parse([...(raw ? JSON.parse(raw) : []), ...(entry ? [entry] : [])])
    .filter(({ grant }) => Date.parse(grant.expiresAt) > Date.now());
  if (entry) await store.set('activityRevocations', JSON.stringify(queue));
  const key = await signer();
  const results = await Promise.allSettled(queue.map(({ origin, grant }) => gateway(origin, 'activity/revoke', {
    ...grant, signature: key.sign(activityRevocationInput(grant)),
  })));
  await store.set('activityRevocations', JSON.stringify(queue.filter((_, index) => results[index].status === 'rejected')));
}

async function activityCommand(api: ControlPlaneClient, entry: ActivityEntry, action: 'activity-activate' | 'activity-revoke') {
  const { grant } = entry;
  const key = await signer();
  const proof = { action, sequence: action === 'activity-activate' ? 1 : 2, installationId: key.installationId, grantRevision: grant.grantRevision };
  return api.aiSessions.notificationDevice({ scope: 'control-plane', device: {
    ...proof, signature: key.sign(notificationDeviceInput(grant.senderPublicKey, proof)),
  } });
}

async function retireActivity(entry: ActivityEntry, api?: ControlPlaneClient) {
  await nativePush?.configureActivity?.(null);
  await store.set('activity', 'null');
  if (api) void activityCommand(api, entry, 'activity-revoke').catch(() => undefined);
  await flushActivityRevocations(entry);
}

export function syncActivitySubscription(api: ControlPlaneClient | undefined, profile: MobileControlPlaneProfile,
  target: ActivityScope | undefined, language: 'zh' | 'en', current: () => boolean) {
  return exclusive(async () => {
    if (!nativePush?.configured || !nativePush.activityRegistration || !nativePush.configureActivity || !current()) return;
    const old = await savedActivity();
    const same = old?.profile === profileKey(profile);
    if (old?.activated && same && target && api && old.language === language
      && JSON.stringify(old.target) === JSON.stringify(ActivityScopeSchema.parse(target)) && Date.parse(old.grant.expiresAt) > Date.now() + 60_000) {
      const existing = await nativePush.activityRegistration(true);
      if (!current()) return;
      if (existing && old.tokenKey === existing.tokenKey && old.previewX === existing.previewX) {
        await nativePush.configureActivity(JSON.stringify({ ...old.grant, origin: old.origin }));
        return old.grant.expiresAt;
      }
    }
    if (!current()) return;
    if (old) await retireActivity(old, same ? api : undefined);
    if (!api || !target || !current()) return;
    const registration = await nativePush.activityRegistration(false);
    if (!registration || !current()) return;
    const key = await signer();
    const { token, tokenKey, previewX, previewY } = registration;
    const offer = await api.aiSessions.notificationDevice({ scope: 'control-plane', device: {
      action: 'activity-prepare', installationId: key.installationId, target,
      ...(previewX && previewY && { previewKey: { kty: 'EC', crv: 'P-256', x: previewX, y: previewY } }),
    } });
    if (offer.status !== 'activity-pending' || !current()) return;
    const grant = ActivityGrantSchema.parse(offer.grant);
    const publicKey = Uint8Array.from(atob(grant.senderPublicKey.replace(/-/g, '+').replace(/_/g, '/') + '='), (char) => char.charCodeAt(0));
    const fingerprint = encode(new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, publicKey)));
    if (`sha256:${fingerprint}` !== profile.identity.publicKeyFingerprint || grant.installationId !== key.installationId
      || Date.parse(grant.expiresAt) <= Date.now()) throw new Error('Invalid activity grant');
    const { origin } = offer;
    const input = { ...grant, token, tokenKey, language };
    const entry = { profile: profileKey(profile), cloud: profile.access.kind !== 'direct', origin, grant, target, language, tokenKey, previewX };
    const context = { revision: grant.grantRevision, scope: target.kind };
    diagnosticLog.info('activity.subscription.prepared', context);
    await gateway(origin, 'activity/register', { ...input, signature: key.sign(activityRegistrationInput(input)) });
    diagnosticLog.info('activity.subscription.registered', context);
    try {
      if (!current()) throw new Error('Activity selection changed');
      await nativePush.configureActivity(JSON.stringify({ ...grant, origin }));
      const result = await activityCommand(api, entry, 'activity-activate');
      if (result.status !== 'active' || !current()) throw new Error('Activity activation failed');
      await store.set('activity', JSON.stringify({ ...entry, activated: true }));
      diagnosticLog.info('activity.subscription.activated', context);
      return grant.expiresAt;
    } catch (error) {
      await retireActivity(entry, api);
      throw error;
    }
  });
}

export function subscribeDevice(api: ControlPlaneClient, profile: MobileControlPlaneProfile,
  preferences?: { sound: boolean; preview: boolean }, renewing?: Subscription, current: () => boolean = () => true) {
  return exclusive(async () => {
    if (!nativePush?.configured || !current()) throw new Error('Push unavailable');
    const entries = await all();
    const previous = entries.find((entry) => !entry.nodeId && entry.profile === profileKey(profile) && Date.parse(entry.grant.expiresAt) > Date.now());
    if (renewing && previous?.alias !== renewing.alias) throw new Error('Subscription changed');
    const stored = await store.get(preferenceKey(profile));
    if (!preferences && previous) return previous;
    if (!preferences && stored === 'off') throw new Error('Push disabled');
    const settings = preferences ?? (stored ? z.object({ preview: z.boolean(), sound: z.boolean() }).parse(JSON.parse(stored)) : { preview: false, sound: true });
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
      const allowed = renewing ? await PermissionsAndroid.check(permission)
        : await PermissionsAndroid.request(permission) === PermissionsAndroid.RESULTS.GRANTED;
      if (!allowed) throw Object.assign(new Error('Push denied'), { code: 'PUSH_DENIED' });
    }
    const token = await nativePush.token();
    const tokenVersion = await nativePush.tokenVersion() ?? undefined;
    const key = await signer();
    const alias = Crypto.randomUUID();
    const encryptionKey = await nativePush.generateKey(alias);
    const mode = 'direct' as const;
    let pending: Subscription | undefined;
    try {
      const offer = await api.aiSessions.notificationDevice({ scope: 'control-plane', device: {
        action: 'prepare', mode, installationId: key.installationId, encryptionKey,
        ...(renewing && { previousGrantRevision: renewing.grant.grantRevision }),
      } });
      if (offer.status !== 'pending' || offer.grant.installationId !== key.installationId || offer.grant.mode !== mode
        || offer.grant.encryptionKey.x !== encryptionKey.x || offer.grant.encryptionKey.y !== encryptionKey.y
        || Date.parse(offer.grant.expiresAt) <= Date.now()) throw new Error('Invalid notification registration');
      const grant = NotificationGrantSchema.parse(offer.grant);
      const { origin } = offer;
      const registration = { ...grant, platform: Platform.OS === 'ios' ? 'apns' as const : 'fcm' as const, token, sound: settings.sound };
      if (!current()) throw new Error('Subscription changed');
      const replaced = entries;
      await gateway(origin, 'register', { ...registration, signature: key.sign(notificationRegistrationInput(registration)) });
      pending = { cloud: profile.access.kind === 'cloud-relay', profile: profileKey(profile), origin, grant, alias, sequence: 1, tokenVersion,
        sound: settings.sound, preview: settings.preview };
      await nativePush.configure(alias, JSON.stringify(grant), settings.preview);
      const action = { action: 'activate' as const, sequence: 1, installationId: grant.installationId, grantRevision: grant.grantRevision };
      const result = await api.aiSessions.notificationDevice({ scope: 'control-plane', device: { ...action, signature: key.sign(notificationDeviceInput(grant.senderPublicKey, action)) } });
      if (result.status !== 'active') throw new Error('Notification activation failed');
      if (!current()) throw new Error('Subscription changed');
      await store.set(preferenceKey(profile), JSON.stringify({ preview: settings.preview, sound: settings.sound }));
      await save([pending]);
      for (const old of replaced) {
        await nativePush.remove(old.alias, old.grant.senderPublicKey).catch(() => undefined);
      }
      if (replaced.length) await flushRevocations(replaced).catch(() => undefined);
      return pending;
    } catch (error) {
      await nativePush.remove(alias, pending?.grant.senderPublicKey ?? '').catch(() => undefined);
      if (pending) await flushRevocations([pending]).catch(() => undefined);
      throw error;
    }
  });
}

export async function reportDevice(api: ControlPlaneClient, item: Subscription, action: 'foreground' | 'background' | 'presented', notificationId?: string) {
  const device = await exclusive(async () => {
    const entries = await all();
    const entry = entries.find((candidate) => candidate.alias === item.alias);
    if (!entry || Date.parse(entry.grant.expiresAt) <= Date.now()) return;
    const key = await signer();
    if (entry.grant.installationId !== key.installationId) return;
    const proof = { action, notificationId, installationId: key.installationId,
      grantRevision: entry.grant.grantRevision, sequence: ++entry.sequence };
    await save(entries, false);
    return { ...proof, signature: key.sign(notificationDeviceInput(entry.grant.senderPublicKey, proof)) } as NotificationDeviceRequest['device'];
  });
  if (device) return api.aiSessions.notificationDevice({ scope: 'control-plane', device });
}
