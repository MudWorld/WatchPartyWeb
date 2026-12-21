import { AvatarCatalogItem, Profile } from './types';

const AVATAR_PUBLIC_PREFIX = '/storage/v1/object/public/avatars/';

export function avatarCatalogUrl(item: AvatarCatalogItem): string {
  const direct = (item.url || item.image_url || '').trim();
  if (direct) return direct;
  const rel = (item.storage_path || item.path || '').trim().replace(/^\/+/, '');
  if (!rel) return '';
  if (/^https?:\/\//i.test(rel)) return rel;
  return `${AVATAR_PUBLIC_PREFIX}${encodeURIComponent(rel)}`;
}

export function resolveProfileAvatarUrl(
  profile: { avatar_url?: string | null; avatar_id?: string | null } | null | undefined,
  catalog: AvatarCatalogItem[],
): string | null {
  if (!profile) return null;
  const rawUrl = (profile.avatar_url || '').trim();
  if (rawUrl) {
    if (/^https?:\/\//i.test(rawUrl) || rawUrl.startsWith('/')) return rawUrl;
    return `${AVATAR_PUBLIC_PREFIX}${encodeURIComponent(rawUrl)}`;
  }
  const id = (profile.avatar_id || '').trim();
  if (!id) return null;
  const exact = catalog.find((c) => c.id === id);
  if (exact) {
    const u = avatarCatalogUrl(exact);
    if (u) return u;
  }
  const byPrefix = catalog.find((c) => {
    const sp = (c.storage_path || c.path || '').trim();
    return sp === id || sp.startsWith(`${id}_`) || sp.startsWith(`${id}.`);
  });
  if (byPrefix) {
    const u = avatarCatalogUrl(byPrefix);
    if (u) return u;
  }
  if (/\.(png|jpg|jpeg|webp)$/i.test(id)) {
    return `${AVATAR_PUBLIC_PREFIX}${encodeURIComponent(id)}`;
  }
  return null;
}

export function enrichProfileAvatars(profiles: Profile[], catalog: AvatarCatalogItem[]): Profile[] {
  return profiles.map((p) => ({
    ...p,
    resolved_avatar_url: resolveProfileAvatarUrl(p, catalog),
  }));
}

export function toAbsoluteAvatarUrl(url?: string | null): string | null {
  const s = (url || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (typeof window !== 'undefined' && s.startsWith('/')) {
    return `${window.location.origin}${s}`;
  }
  return s;
}

export function contrastTextColor(hex?: string | null): string {
  const clean = (hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#ffffff';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.65 ? '#11131d' : '#ffffff';
}
