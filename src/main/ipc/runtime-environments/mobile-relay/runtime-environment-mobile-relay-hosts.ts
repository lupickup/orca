import { prepareRuntimeEnvironmentBrowserPlacement } from '../browser-hosting/runtime-environment-browser-placement'
import type { MobileDesktopRelayHosts } from '../../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { getRuntimeEnvironmentRegistryRoot } from '../catalog/runtime-environment-registry-root'
import { getActiveTeamCapabilities } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { RemoteServerPolicySettingsReader } from '../../../updater/releases/remote-server-release-policy'
import { createSharedRuntimeEnvironmentMobileRelayHosts } from './runtime-environment-mobile-relay-hosts-core'

export { retireMobileDesktopRelayEnvironment } from './runtime-environment-mobile-relay-hosts-core'

let rewriteStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null
let rewriteUpdaterStatusResultFn: ((result: Record<string, unknown>) => boolean) | null = null

/** Relay requests use exact saved environment IDs. */
export function createRuntimeEnvironmentMobileRelayHosts(
  getSettingsReader?: () => RemoteServerPolicySettingsReader | null | undefined
): MobileDesktopRelayHosts {
  const userDataPath = getRuntimeEnvironmentRegistryRoot()
  return {
    ...createSharedRuntimeEnvironmentMobileRelayHosts(),
    enforceUpdaterPolicy: async ({ host, method, params, signal }) => {
      const { dispatchRemoteServerUpdaterPolicy } =
        await import('../connectivity/remote-server-updater-policy-gate')
      return dispatchRemoteServerUpdaterPolicy({
        userDataPath,
        environmentId: host.environmentId,
        runtimeId: null,
        expectedPairingRevision: host.pairingRevision,
        method,
        params,
        settingsReader: getSettingsReader?.(),
        signal
      })
    },
    prepareRelayedStatus: async () => {
      if (getActiveTeamCapabilities()?.teamPolicy !== undefined && !rewriteStatusResultFn) {
        const mod = await import('../../../updater/releases/remote-server-release-policy')
        rewriteStatusResultFn = mod.rewriteStatusResultWithClientPolicy
        rewriteUpdaterStatusResultFn = mod.rewriteUpdaterStatusResultWithClientPolicy
      }
    },
    rewriteRelayedStatus: (result) =>
      getActiveTeamCapabilities()?.teamPolicy !== undefined && rewriteStatusResultFn !== null
        ? rewriteStatusResultFn(result)
        : false,
    rewriteRelayedUpdaterStatus: (result) =>
      getActiveTeamCapabilities()?.teamPolicy !== undefined && rewriteUpdaterStatusResultFn !== null
        ? rewriteUpdaterStatusResultFn(result)
        : false,
    prepareBrowserHost: (host, enabled) =>
      prepareRuntimeEnvironmentBrowserPlacement(userDataPath, {
        selector: host.environmentId,
        expectedPairingRevision: host.pairingRevision,
        preference: 'auto',
        requireStatus: true,
        enabled
      })
  }
}
