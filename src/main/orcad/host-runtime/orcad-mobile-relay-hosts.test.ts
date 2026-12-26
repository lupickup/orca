// @orca-isolated-worker -- uses inline environment store and closes process-wide store owner.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { clearEnvironmentListCache } from '../../../shared/remote-runtime/host-store/runtime-environment-store-list-cache'
import {
  closeEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '../../../shared/remote-runtime/host-store/runtime-environment-store-worker-client'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { MobileDesktopRelayHosts } from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  connectPhone,
  pair
} from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-phone.test-fixture'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../../runtime/rpc/methods/pairing/pairing'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { installOrcadMobileRelay, refuseSelfRelay } from './orcad-mobile-relay-hosts'

const cleanups: (() => Promise<void> | void)[] = []
const tempDirs: string[] = []

beforeAll(() => useInlineEnvironmentStoreForCli())
beforeEach(() => {
  clearEnvironmentListCache()
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  clearEnvironmentListCache()
  await removeTempDirs(tempDirs.splice(0))
})
afterAll(async () => {
  await closeEnvironmentStore()
})

async function startHeadlessTopology() {
  const userData = mkdtempSync(join(tmpdir(), 'orca-orcad-relay-app-'))
  tempDirs.push(userData)
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  async function startServer(name: string) {
    const runtime = new OrcaRuntimeService()
    const server = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath: mkdtempSync(join(userData, name)),
      methods: [...STATUS_METHODS, ...PAIRING_METHODS],
      enableWebSocket: true,
      wsPort: 0
    })
    const frames: { method: string; executionHost?: unknown }[] = []
    const dispatch = server['parts'].webSocketRequests.handle.bind(
      server['parts'].webSocketRequests
    )
    server['parts'].webSocketRequests.handle = (...args) => {
      frames.push(
        z
          .object({ method: z.string(), executionHost: z.unknown().optional() })
          .parse(JSON.parse(args[0]))
      )
      return dispatch(...args)
    }
    runtime.setAgentSenderPeerKey(() => server.getE2EEPublicKey())
    await server.start()
    cleanups.push(() => server.stop())
    return { server, runtime, frames }
  }
  const headless = await startServer('headless')
  const peer = await startServer('peer')
  const save = async (name: string, target: OrcaRuntimeRpcServer) =>
    (
      await addEnvironmentFromPairingCode(userData, {
        name,
        pairingCode: encodePairingOffer(pair(target, 'runtime', 'Headless host'))
      })
    ).id
  const peerEnvironmentId = await save('Peer', peer.server)
  installOrcadMobileRelay(headless.server, headless.runtime, userData, (cleanup) =>
    cleanups.push(cleanup)
  )
  const links = (server: OrcaRuntimeRpcServer) =>
    server['parts'].serverRelay.relay?.['links'].size ?? 0
  return { headless, peer, peerEnvironmentId, save, links, userData }
}

const statusReply = z.object({ result: z.object({ peerFingerprint: z.string() }) })

it('relays a phone paired to headless orcad to its paired server, and not further on mutual pairing', async () => {
  const { headless, peer, peerEnvironmentId, links } = await startHeadlessTopology()
  // The peer is paired back to the headless host and relays to it too.
  const backPairing = pair(headless.server, 'runtime', 'Peer')
  const backHosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    resolve: async (environmentId) => ({
      environmentId,
      fence: backPairing.endpoint,
      pairing: backPairing
    }),
    call: async () => {
      throw new Error('the peer must never relay a request it was handed')
    },
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => true })
  }
  peer.server.setMobileDesktopRelayHosts(backHosts)
  const phone = await connectPhone(headless.server, 'Seed phone', cleanups)

  phone.send('peer', 'status.get', {}, `runtime:${peerEnvironmentId}`)
  const peerStatus = statusReply.parse(await phone.next('peer')).result
  phone.send('own', 'status.get', {}, null)
  const ownStatus = statusReply.parse(await phone.next('own')).result
  expect(peerStatus.peerFingerprint).not.toBe(ownStatus.peerFingerprint)

  // Routing targets belong to the first hop: the peer never sees one, so it cannot relay again.
  expect(peer.frames.some((frame) => frame.method === 'status.get')).toBe(true)
  expect(peer.frames.filter((frame) => frame.executionHost !== undefined)).toEqual([])
  expect(links(peer.server)).toBe(0)
  expect(links(headless.server)).toBe(1)

  phone.close()
  await vi.waitFor(() => expect(links(headless.server)).toBe(0))
})

it('never relays to a pairing that points back at the headless host', async () => {
  const { headless, save, links } = await startHeadlessTopology()
  const selfEnvironmentId = await save('Itself', headless.server)
  const phone = await connectPhone(headless.server, 'Seed phone', cleanups)

  phone.send('self', 'status.get', {}, `runtime:${selfEnvironmentId}`)
  expect(await phone.next('self')).toMatchObject({ ok: false })
  expect(links(headless.server)).toBe(0)
})

it('refuses self-pairings in the listing and at resolve', async () => {
  const listed = (id: string, runtimeId: string | null) => ({
    id,
    name: id,
    pairingRevision: 1,
    runtimeId
  })
  const pairing = (publicKeyB64: string) => ({
    v: 2 as const,
    endpoint: 'wss://peer.example/runtime',
    publicKeyB64,
    deviceToken: 'device-token'
  })
  const guarded = refuseSelfRelay(
    {
      list: async () => ({
        environments: [listed('self', 'own'), listed('peer', 'other'), listed('new', null)],
        statusByEnvironmentId: new Map(),
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map()
      }),
      resolve: async (environmentId) => ({
        environmentId,
        fence: '1',
        pairing: pairing(environmentId === 'loop' ? 'own-key' : 'other-key')
      }),
      call: async () => {
        throw new Error('not called')
      },
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {},
      onStatusChanged: () => () => {},
      watchChanges: () => ({ close: () => {}, current: () => true })
    },
    { runtimeId: () => 'own', publicKey: () => 'own-key' }
  )

  const listing = await guarded.list()
  expect(listing.environments.map((environment) => environment.id)).toEqual(['peer', 'new'])
  expect(await guarded.resolve('loop')).toBeNull()
  expect((await guarded.resolve('peer'))?.environmentId).toBe('peer')
})

it('keeps relay access behind pairing scope: a paired desktop or web client is never relayed to a server', async () => {
  const { headless, peer, peerEnvironmentId } = await startHeadlessTopology()
  const web = await connectPhone(headless.server, 'Web client', cleanups, { scope: 'runtime' })

  web.send('peer', 'status.get', {}, `runtime:${peerEnvironmentId}`)
  expect(await web.next('peer')).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  expect(peer.frames.filter((frame) => frame.method === 'status.get')).toEqual([])
})

it('ends relayed links when a server is removed and serves it again once re-saved', async () => {
  const { headless, peer, peerEnvironmentId, save, links, userData } = await startHeadlessTopology()
  const phone = await connectPhone(headless.server, 'Seed phone', cleanups)
  phone.send('before', 'status.get', {}, `runtime:${peerEnvironmentId}`)
  expect(await phone.next('before')).toMatchObject({ ok: true })
  expect(links(headless.server)).toBe(1)

  await removeEnvironment(userData, peerEnvironmentId)
  await vi.waitFor(() => expect(links(headless.server)).toBe(0), { timeout: 10_000 })
  phone.send('after', 'status.get', {}, `runtime:${peerEnvironmentId}`)
  expect(await phone.next('after')).toMatchObject({ ok: false })

  const replacementId = await save('Peer', peer.server)
  phone.send('again', 'status.get', {}, `runtime:${replacementId}`)
  expect(await phone.next('again')).toMatchObject({ ok: true })
  expect(links(headless.server)).toBe(1)
  phone.close()
  await vi.waitFor(() => expect(links(headless.server)).toBe(0))
})
