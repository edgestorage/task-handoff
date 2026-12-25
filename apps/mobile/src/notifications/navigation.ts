import type { MobileControlPlaneProfile } from '../control-plane/profile';
import { sameMobileControlPlaneProfileIdentity } from '../control-plane/profile';

export function sameNotificationProfile(left: MobileControlPlaneProfile, right: MobileControlPlaneProfile) {
  if (!sameMobileControlPlaneProfileIdentity(left, right)) return false;
  if (left.access.kind === 'direct') return right.access.kind === 'direct' && left.access.secureSessionKey === right.access.secureSessionKey;
  return right.access.kind === 'cloud-relay' && left.access.accountSession.id === right.access.accountSession.id
    && left.access.accountSession.secureCredentialKey === right.access.accountSession.secureCredentialKey;
}

export function notificationProfiles(origin: MobileControlPlaneProfile, profiles: readonly MobileControlPlaneProfile[], active?: MobileControlPlaneProfile) {
  if (!active || !sameNotificationProfile(origin, active)) return [];
  return profiles.filter((candidate) => sameNotificationProfile(origin, candidate));
}
