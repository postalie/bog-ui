import type { PanelRelease, PanelUpdateInfo } from '@/schemas/panel-update';

export const DEV_RELEASE_TAG = 'dev-latest';
export type UpdateChannel = 'release' | 'dev';

// The build a channel follows: the newest stable tag, or the rolling dev build.
export function releaseForChannel(
  info: PanelUpdateInfo | undefined,
  channel: UpdateChannel,
): PanelRelease | undefined {
  return info?.releases.find((r) =>
    channel === 'dev' ? r.tag === DEV_RELEASE_TAG : r.tag !== DEV_RELEASE_TAG && !r.prerelease,
  );
}

// Mirrors service.nodeRunsRelease: "3.12.1" against v3.12.1, "dev+abc1234" against dev-latest's commit.
export function runsRelease(panelVersion: string | undefined, release: PanelRelease): boolean {
  const version = (panelVersion ?? '').trim();
  if (release.tag === DEV_RELEASE_TAG) {
    if (!version.startsWith('dev+') || !release.commit) return false;
    const commit = version.slice(4);
    return (
      commit.startsWith(release.commit.slice(0, commit.length)) || release.commit.startsWith(commit)
    );
  }
  return version.replace(/^v/, '') === release.tag.replace(/^v/, '');
}

export function channelOf(panelVersion: string | undefined): UpdateChannel {
  return (panelVersion ?? '').startsWith('dev+') ? 'dev' : 'release';
}

function semver(v: string): [number, number, number] | null {
  const m = v
    .trim()
    .replace(/^v/, '')
    .match(/^(\d+)\.(\d+)\.(\d+)$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// Mirrors service.releaseIsUpgrade: a stable release never replaces a newer stable version.
export function isUpgrade(panelVersion: string | undefined, release: PanelRelease): boolean {
  if (runsRelease(panelVersion, release)) return false;
  if (release.tag === DEV_RELEASE_TAG) return true;
  const target = semver(release.tag);
  const current = semver(panelVersion ?? '');
  if (!target || !current) return true;
  for (let i = 0; i < 3; i++) {
    if (target[i] !== current[i]) return target[i] > current[i];
  }
  return false;
}

// A newer build of the channel the node is on, or undefined when it is current or unknown.
export function availableUpdate(
  panelVersion: string | undefined,
  info: PanelUpdateInfo | undefined,
): PanelRelease | undefined {
  if (!panelVersion || !info) return undefined;
  const latest = releaseForChannel(info, channelOf(panelVersion));
  return latest && isUpgrade(panelVersion, latest) ? latest : undefined;
}

export function releaseLabel(release: PanelRelease): string {
  return release.tag === DEV_RELEASE_TAG
    ? `dev · ${release.commit || DEV_RELEASE_TAG}`
    : release.tag;
}
