import type { OrcadOptions } from '../serve-startup/orcad-start-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { MobileDesktopRelayHosts } from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  createSharedRuntimeEnvironmentMobileRelayHosts,
  pairingRevision,
  retireMobileDesktopRelayEnvironment
} from '../../ipc/runtime-environments/mobile-relay/runtime-environment-mobile-relay-hosts-core'
import { retireRemoteRuntimeTransports } from '../../ipc/runtime-environments/connections/runtime-environment-transport-retirement'
import { createSavedRuntimeEnvironmentStatusActivator } from '../../ipc/runtime-environments/status/runtime-environment-status-activation'

export type OrcadRelayIdentity = {
  runtimeId: () => string
  /** This host's own E2EE public key, the one a pairing to this host carries. */
  publicKey: () => string | null
}

/**
 * Relay hosts for headless `orcad`: the paired-server registry is the only host source, so a phone
 * paired to this always-on server reaches every server paired to it.
 *
 * Loop prevention has two layers. The relay is single-hop (it strips `executionHost` from every
 * forwarded frame, see STRIPPED_ENVELOPE_FIELDS), so A paired with B and B with A never chain.
 * This guard additionally hides a pairing that points back at this host, which would otherwise
 * list this host twice and open a socket to itself.
 */
export function createOrcadMobileRelayHosts(identity: OrcadRelayIdentity): MobileDesktopRelayHosts {
  return refuseSelfRelay(createSharedRuntimeEnvironmentMobileRelayHosts(), identity)
}

export function refuseSelfRelay(
  hosts: MobileDesktopRelayHosts,
  identity: OrcadRelayIdentity
): MobileDesktopRelayHosts {
  return {
    ...hosts,
    list: async () => {
      const listing = await hosts.list()
      const ownRuntimeId = identity.runtimeId()
      const environments = listing.environments.filter(
        (environment) => environment.runtimeId !== ownRuntimeId
      )
      if (environments.length === listing.environments.length) {
        return listing
      }
      const kept = new Set(environments.map((environment) => environment.id))
      return {
        ...listing,
        environments,
        statusByEnvironmentId: new Map(
          [...listing.statusByEnvironmentId].filter(([id]) => kept.has(id))
        )
      }
    },
    resolve: async (...args) => {
      const host = await hosts.resolve(...args)
      // The key is the exact identity of the server a pairing dials; a null runtimeId (never
      // verified) cannot be compared, the key can.
      return host && host.pairing.publicKeyB64 === identity.publicKey() ? null : host
    }
  }
}

/** Phones paired to this always-on host reach every server paired to it, as through a desktop. */
export function installOrcadMobileRelay(
  rpc: Pick<OrcaRuntimeRpcServer, 'setMobileDesktopRelayHosts' | 'getE2EEPublicKey'>,
  runtime: Pick<OrcaRuntimeService, 'getRuntimeId'>,
  userDataPath: string,
  registerCleanup: (cleanup: () => void) => void,
  options: Pick<OrcadOptions, 'noPairing'> = {}
): void {
  // The in-process desktop backend pairs nothing, so it has no phones to relay for.
  if (options.noPairing) {
    return
  }
  const hosts = createOrcadMobileRelayHosts({
    runtimeId: () => runtime.getRuntimeId(),
    publicKey: () => rpc.getE2EEPublicKey()
  })
  rpc.setMobileDesktopRelayHosts(hosts)
  // The registry watch is the hosts' own, so a registry write reaches the relay and this once.
  registerCleanup(
    watchOrcadRelayedEnvironments(userDataPath, (listener) => hosts.onCatalogChanged?.(listener))
  )
  registerCleanup(() => rpc.setMobileDesktopRelayHosts(null))
}

/**
 * Keeps relay state aligned with the saved-server registry on a host with no window: a removed or
 * re-paired server ends the links opened on its old pairing, and a server saved while this host
 * runs gets its status owner, which reconnects it when it comes back from sleep.
 */
export function watchOrcadRelayedEnvironments(
  userDataPath: string,
  watchRegistry: (listener: () => void) => (() => void) | undefined
): () => void {
  let stopped = false
  const known = new Map<string, string>()
  const statuses = createSavedRuntimeEnvironmentStatusActivator(
    () => userDataPath,
    () => !stopped
  )
  let tail: Promise<void> = Promise.resolve()

  const reconcile = async (initial: boolean): Promise<void> => {
    const environments = await listEnvironments(userDataPath)
    if (stopped) {
      return
    }
    const current = new Map(
      environments.map((environment) => [
        environment.id,
        // Not runtimeId: it fills in on first contact, which is no re-pair.
        String(pairingRevision(environment))
      ])
    )
    if (!initial) {
      for (const [id, fence] of known) {
        if (current.get(id) !== fence) {
          // Its owner goes with it, so a same-id re-pair is activated as new.
          statuses.forget(id)
          try {
            retireRemoteRuntimeTransports(id)
          } catch (error) {
            console.warn('[orcad] relayed server transport retirement failed:', error)
          }
          retireMobileDesktopRelayEnvironment(id)
        }
      }
    }
    known.clear()
    for (const [id, fence] of current) {
      known.set(id, fence)
    }
    await statuses.activate(initial ? undefined : { onlyNew: true })
  }
  const run = (initial: boolean): void => {
    tail = tail
      .then(() => reconcile(initial))
      .catch((error: unknown) =>
        console.warn('[orcad] relayed server registry update failed:', error)
      )
  }

  const stopWatch = watchRegistry(() => run(false))
  run(true)
  return () => {
    stopped = true
    stopWatch?.()
  }
}
