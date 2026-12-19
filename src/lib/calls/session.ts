/**
 * CallSession — the WebRTC engine behind VoidTalk calls (1:1 and group).
 *
 * Topology: full mesh. Every participant has one RTCPeerConnection to every
 * other participant, so media goes directly device-to-device (or through the
 * TURN relay when a direct path is impossible) and never through a server
 * that could decrypt it.
 *
 * Encryption: WebRTC always encrypts media with DTLS-SRTP. What normally makes
 * that weaker than "end-to-end" is the signalling server, which could swap the
 * DTLS fingerprints in the SDP and sit in the middle. Here every signalling
 * message is sealed with the pair's end-to-end keys (see signaling.ts), so the
 * fingerprints are authenticated by the same identity keys that protect
 * messages, and the server can neither read nor alter them. Both sides can
 * additionally compare the emoji key derived from the two fingerprints.
 *
 * This file has no React and no Firebase in it: signalling is injected, which
 * keeps it testable and reusable in a native WebView shell.
 */

export type SignalPayload =
  | { t: 'offer'; sdp: string; restart?: boolean }
  | { t: 'answer'; sdp: string }
  | { t: 'ice'; c: RTCIceCandidateInit[] }
  | { t: 'bye' }

export interface RosterEntry {
  uid: string
  session: string
  joinedAt: number
}

export interface SignalEnvelope {
  from: string
  fromSession: string
  toSession: string
  payload: SignalPayload
}

export interface Signaling {
  join(self: RosterEntry): Promise<void>
  heartbeat(): Promise<void>
  leave(): Promise<void>
  send(to: RosterEntry, payload: SignalPayload): Promise<void>
  /** Live list of participants (stale ones already filtered out). */
  onRoster(cb: (entries: RosterEntry[]) => void): () => void
  onSignal(cb: (env: SignalEnvelope) => void): () => void
}

export type PeerConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'failed'

export interface RemoteParticipant {
  uid: string
  session: string
  stream: MediaStream
  mic: boolean
  cam: boolean
  screen: boolean
  speaking: boolean
  connection: PeerConnectionState
  relayed: boolean
}

export interface LocalState {
  stream: MediaStream
  mic: boolean
  cam: boolean
  screen: boolean
  speaking: boolean
  facing: 'user' | 'environment'
}

export interface SessionOptions {
  uid: string
  signaling: Signaling
  iceServers: RTCIceServer[]
  localStream: MediaStream
  /** Upper bound for each outgoing video stream (bits per second). */
  maxVideoBitrate?: number
  /** Camera constraints used when the camera is switched on mid-call. */
  videoConstraints?: MediaTrackConstraints
  iceTransportPolicy?: RTCIceTransportPolicy
  onChange?: () => void
  onError?: (message: string, error: unknown) => void
}

const HEARTBEAT_MS = 10_000
const SPEAKING_POLL_MS = 250
const SPEAKING_LEVEL = 0.035
const RECONNECT_GRACE_MS = 4_000
const MAX_ICE_RESTARTS = 3

function randomId(): string {
  const b = crypto.getRandomValues(new Uint8Array(9))
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

/** sha-256 DTLS fingerprint from an SDP blob. */
export function sdpFingerprint(sdp: string | undefined | null): string | null {
  const m = sdp?.match(/^a=fingerprint:sha-256 ([0-9A-Fa-f:]+)/m)
  return m ? m[1].toUpperCase() : null
}

// 64 easily told-apart emoji: 4 of them = 24 bits shown, like Telegram's key.
const EMOJI = [
  '🐶', '🐱', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🐔', '🐧', '🐦', '🦉',
  '🐴', '🦄', '🐝', '🦋', '🐌', '🐞', '🐢', '🐍', '🐙', '🦀', '🐬', '🐳', '🦈', '🐘', '🦒', '🦘',
  '🌵', '🌲', '🍀', '🍁', '🌻', '🌹', '🍄', '🌙', '⭐', '🔥', '🌈', '❄️', '⚡', '🍎', '🍋', '🍉',
  '🍇', '🍓', '🍒', '🥑', '🥕', '🌽', '🍕', '🎁', '🎈', '🎸', '🚀', '⚓', '🔑', '💎', '🔔', '⚽',
]

/** The same 4 emoji on both ends of a 1:1 call, derived from both DTLS fingerprints. */
export async function emojiKey(fpA: string, fpB: string): Promise<string[]> {
  const input = new TextEncoder().encode(['voidtalk/call-key/v1', ...[fpA, fpB].sort()].join('|'))
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  const bits = (h[0] << 16) | (h[1] << 8) | h[2]
  return [18, 12, 6, 0].map((s) => EMOJI[(bits >> s) & 63])
}

class Peer {
  pc: RTCPeerConnection
  dc: RTCDataChannel | null = null
  stream = new MediaStream()
  state = { mic: true, cam: false, screen: false }
  speaking = false
  connection: PeerConnectionState = 'connecting'
  relayed = false
  pendingRemote: RTCIceCandidateInit[] = []
  outgoing: RTCIceCandidateInit[] = []
  flushTimer: ReturnType<typeof setTimeout> | null = null
  reconnectTimer: ReturnType<typeof setTimeout> | null = null
  restarts = 0
  answered = false
  closed = false

  constructor(public remote: RosterEntry, public initiator: boolean, config: RTCConfiguration) {
    this.pc = new RTCPeerConnection(config)
  }

  close() {
    this.closed = true
    if (this.flushTimer) clearTimeout(this.flushTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    try { this.dc?.close() } catch { /* already closed */ }
    try { this.pc.close() } catch { /* already closed */ }
  }
}

export class CallSession {
  readonly uid: string
  readonly sessionId = randomId()
  private opts: SessionOptions
  private peers = new Map<string, Peer>()
  private orphanIce = new Map<string, RTCIceCandidateInit[]>() // "uid|session" → candidates before the offer
  private local: LocalState
  private cameraTrack: MediaStreamTrack | null = null
  private screenTrack: MediaStreamTrack | null = null
  private unsubs: Array<() => void> = []
  private timers: Array<ReturnType<typeof setInterval>> = []
  private audioCtx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private stopped = false

  constructor(opts: SessionOptions) {
    this.opts = opts
    this.uid = opts.uid
    const stream = opts.localStream
    this.cameraTrack = stream.getVideoTracks()[0] || null
    this.local = {
      stream,
      mic: stream.getAudioTracks().some((t) => t.enabled),
      cam: !!this.cameraTrack,
      screen: false,
      speaking: false,
      facing: 'user',
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    const { signaling } = this.opts
    this.unsubs.push(signaling.onSignal((env) => { void this.onSignal(env) }))
    this.unsubs.push(signaling.onRoster((entries) => this.onRoster(entries)))
    await signaling.join({ uid: this.uid, session: this.sessionId, joinedAt: Date.now() })
    this.timers.push(setInterval(() => { signaling.heartbeat().catch(() => {}) }, HEARTBEAT_MS))
    this.timers.push(setInterval(() => this.pollSpeaking(), SPEAKING_POLL_MS))
    this.setupLocalAnalyser()
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.timers.forEach(clearInterval)
    this.unsubs.forEach((u) => u())
    const byes = [...this.peers.values()].map((p) => this.opts.signaling.send(p.remote, { t: 'bye' }).catch(() => {}))
    this.peers.forEach((p) => p.close())
    this.peers.clear()
    await Promise.race([Promise.all(byes), new Promise((r) => setTimeout(r, 1500))])
    await this.opts.signaling.leave().catch(() => {})
    this.local.stream.getTracks().forEach((t) => t.stop())
    this.screenTrack?.stop()
    this.audioCtx?.close().catch(() => {})
  }

  // ── Snapshot for the UI ───────────────────────────────────────────────────

  get localState(): LocalState {
    return { ...this.local }
  }

  get remotes(): RemoteParticipant[] {
    return [...this.peers.values()].map((p) => ({
      uid: p.remote.uid,
      session: p.remote.session,
      stream: p.stream,
      mic: p.state.mic,
      cam: p.state.cam,
      screen: p.state.screen,
      speaking: p.speaking,
      connection: p.connection,
      relayed: p.relayed,
    }))
  }

  /** Emoji key for a 1:1 call (null until the connection is set up). */
  async emojiFor(uid: string): Promise<string[] | null> {
    const p = this.peers.get(uid)
    const a = sdpFingerprint(p?.pc.localDescription?.sdp)
    const b = sdpFingerprint(p?.pc.currentRemoteDescription?.sdp)
    return a && b ? emojiKey(a, b) : null
  }

  /** Raw connections, for diagnostics and tests. */
  debugConnections(): Map<string, RTCPeerConnection> {
    return new Map([...this.peers].map(([uid, p]) => [uid, p.pc]))
  }

  private changed() {
    if (!this.stopped) this.opts.onChange?.()
  }

  // ── Local media controls ──────────────────────────────────────────────────

  setMic(on: boolean) {
    this.local.stream.getAudioTracks().forEach((t) => { t.enabled = on })
    this.local.mic = on
    this.broadcastState()
    this.changed()
  }

  async setCamera(on: boolean): Promise<void> {
    if (on === this.local.cam) return
    if (on) {
      const constraints = { ...(this.opts.videoConstraints || {}), facingMode: this.local.facing }
      const s = await navigator.mediaDevices.getUserMedia({ video: constraints })
      this.cameraTrack = s.getVideoTracks()[0]
      this.local.stream.addTrack(this.cameraTrack)
      this.local.cam = true
      if (!this.local.screen) await this.sendVideo(this.cameraTrack)
    } else {
      if (this.cameraTrack) {
        this.cameraTrack.stop()
        this.local.stream.removeTrack(this.cameraTrack)
      }
      this.cameraTrack = null
      this.local.cam = false
      if (!this.local.screen) await this.sendVideo(null)
    }
    this.broadcastState()
    this.changed()
  }

  async flipCamera(): Promise<void> {
    this.local.facing = this.local.facing === 'user' ? 'environment' : 'user'
    if (!this.local.cam) return
    const constraints = { ...(this.opts.videoConstraints || {}), facingMode: this.local.facing }
    // Stop first: many phones can't open both cameras at once.
    if (this.cameraTrack) { this.cameraTrack.stop(); this.local.stream.removeTrack(this.cameraTrack) }
    const s = await navigator.mediaDevices.getUserMedia({ video: constraints })
    this.cameraTrack = s.getVideoTracks()[0]
    this.local.stream.addTrack(this.cameraTrack)
    if (!this.local.screen) await this.sendVideo(this.cameraTrack)
    this.changed()
  }

  async setScreenShare(on: boolean): Promise<void> {
    if (on === this.local.screen) return
    if (on) {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false })
      this.screenTrack = s.getVideoTracks()[0]
      this.screenTrack.contentHint = 'detail'
      this.screenTrack.addEventListener('ended', () => { void this.setScreenShare(false) })
      this.local.screen = true
      await this.sendVideo(this.screenTrack)
    } else {
      this.screenTrack?.stop()
      this.screenTrack = null
      this.local.screen = false
      await this.sendVideo(this.cameraTrack)
    }
    this.broadcastState()
    this.changed()
  }

  /** The track the local preview should show (screen while sharing, else camera). */
  get previewTrack(): MediaStreamTrack | null {
    return this.screenTrack || this.cameraTrack
  }

  private async sendVideo(track: MediaStreamTrack | null) {
    await Promise.all([...this.peers.values()].map(async (p) => {
      const t = p.pc.getTransceivers().find((x) => x.receiver.track.kind === 'video')
      if (t) await t.sender.replaceTrack(track).catch((e) => console.warn('[calls] replaceTrack failed', e))
    }))
  }

  private broadcastState() {
    const msg = JSON.stringify({ t: 'state', mic: this.local.mic, cam: this.local.cam || this.local.screen, screen: this.local.screen })
    this.peers.forEach((p) => {
      if (p.dc?.readyState === 'open') try { p.dc.send(msg) } catch { /* channel closing */ }
    })
  }

  // ── Roster & signalling ───────────────────────────────────────────────────

  private onRoster(entries: RosterEntry[]) {
    if (this.stopped) return
    const present = new Map(entries.filter((e) => e.uid !== this.uid).map((e) => [e.uid, e]))
    // Gone, or rejoined with a new session (page reload): drop the old connection.
    for (const [uid, p] of this.peers) {
      const e = present.get(uid)
      if (!e || e.session !== p.remote.session) {
        p.close()
        this.peers.delete(uid)
        this.changed()
      }
    }
    // The participant with the smaller uid sends the offer, so offers never collide.
    for (const e of present.values()) {
      if (!this.peers.has(e.uid) && this.uid < e.uid) void this.initiate(e)
    }
  }

  private async onSignal(env: SignalEnvelope) {
    if (this.stopped || env.toSession !== this.sessionId) return
    const { payload } = env
    let peer = this.peers.get(env.from)

    if (payload.t === 'bye') {
      if (peer && peer.remote.session === env.fromSession) {
        peer.close()
        this.peers.delete(env.from)
        this.changed()
      }
      return
    }

    if (payload.t === 'ice') {
      if (!peer || peer.remote.session !== env.fromSession) {
        // The offer may still be on its way: keep the candidates for a moment.
        const key = `${env.from}|${env.fromSession}`
        this.orphanIce.set(key, [...(this.orphanIce.get(key) || []), ...payload.c].slice(-50))
        return
      }
      for (const c of payload.c) await this.addRemoteCandidate(peer, c)
      return
    }

    if (payload.t === 'offer') {
      if (peer && peer.remote.session !== env.fromSession) {
        peer.close()
        this.peers.delete(env.from)
        peer = undefined
      }
      if (!peer) {
        if (this.uid < env.from) return // we're the offerer for this pair; ignore a stray offer
        peer = this.createPeer({ uid: env.from, session: env.fromSession, joinedAt: Date.now() }, false)
      }
      await this.answer(peer, payload.sdp)
      return
    }

    if (payload.t === 'answer' && peer && peer.remote.session === env.fromSession) {
      if (peer.pc.signalingState !== 'have-local-offer') return
      try {
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp })
        await this.drainCandidates(peer)
      } catch (e) {
        console.warn('[calls] bad answer', e)
      }
    }
  }

  // ── Peer connections ──────────────────────────────────────────────────────

  private createPeer(remote: RosterEntry, initiator: boolean): Peer {
    const peer = new Peer(remote, initiator, {
      iceServers: this.opts.iceServers,
      iceTransportPolicy: this.opts.iceTransportPolicy || 'all',
      bundlePolicy: 'max-bundle',
    })
    this.peers.set(remote.uid, peer)
    const { pc } = peer

    pc.onicecandidate = (e) => {
      if (e.candidate) peer.outgoing.push(e.candidate.toJSON())
      // Batch candidates: one encrypted signalling write per ~120 ms instead of one per candidate.
      if (!peer.flushTimer) peer.flushTimer = setTimeout(() => this.flushCandidates(peer), e.candidate ? 120 : 0)
    }
    pc.ontrack = (e) => {
      if (!peer.stream.getTracks().includes(e.track)) peer.stream.addTrack(e.track)
      e.track.onunmute = () => this.changed()
      this.changed()
    }
    pc.ondatachannel = (e) => this.bindDataChannel(peer, e.channel)
    pc.onconnectionstatechange = () => this.onConnectionState(peer)
    this.changed()
    return peer
  }

  private async initiate(remote: RosterEntry) {
    const peer = this.createPeer(remote, true)
    const { pc } = peer
    const audio = this.local.stream.getAudioTracks()[0]
    const video = this.previewTrack
    // Always negotiate both kinds, so turning the camera on later is a simple
    // replaceTrack with no renegotiation.
    pc.addTransceiver(audio || 'audio', { direction: 'sendrecv', streams: [this.local.stream] })
    pc.addTransceiver(video || 'video', { direction: 'sendrecv', streams: [this.local.stream] })
    this.bindDataChannel(peer, pc.createDataChannel('ctl', { ordered: true }))
    try {
      await pc.setLocalDescription(await pc.createOffer())
      if (peer.closed) return
      await this.opts.signaling.send(remote, { t: 'offer', sdp: pc.localDescription!.sdp })
    } catch (e) {
      this.reportError(e, 'Could not start the call connection')
    }
  }

  private async answer(peer: Peer, sdp: string) {
    const { pc } = peer
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp })
      if (!peer.answered) {
        peer.answered = true
        const audio = this.local.stream.getAudioTracks()[0] || null
        const video = this.previewTrack
        for (const t of pc.getTransceivers()) {
          const kind = t.receiver.track.kind
          t.direction = 'sendrecv'
          await t.sender.replaceTrack(kind === 'audio' ? audio : video)
          try { (t.sender as any).setStreams?.(this.local.stream) } catch { /* optional API */ }
        }
        const key = `${peer.remote.uid}|${peer.remote.session}`
        for (const c of this.orphanIce.get(key) || []) peer.pendingRemote.push(c)
        this.orphanIce.delete(key)
      }
      await pc.setLocalDescription(await pc.createAnswer())
      await this.drainCandidates(peer)
      if (peer.closed) return
      await this.opts.signaling.send(peer.remote, { t: 'answer', sdp: pc.localDescription!.sdp })
    } catch (e) {
      this.reportError(e, 'Could not answer the call connection')
    }
  }

  private flushCandidates(peer: Peer) {
    peer.flushTimer = null
    if (!peer.outgoing.length || peer.closed) return
    const c = peer.outgoing.splice(0)
    this.opts.signaling.send(peer.remote, { t: 'ice', c }).catch((e) => console.warn('[calls] ICE send failed', e))
  }

  private async addRemoteCandidate(peer: Peer, c: RTCIceCandidateInit) {
    if (!peer.pc.remoteDescription) {
      peer.pendingRemote.push(c)
      return
    }
    try { await peer.pc.addIceCandidate(c) } catch (e) { console.warn('[calls] addIceCandidate', e) }
  }

  private async drainCandidates(peer: Peer) {
    const list = peer.pendingRemote.splice(0)
    for (const c of list) await this.addRemoteCandidate(peer, c)
  }

  private bindDataChannel(peer: Peer, dc: RTCDataChannel) {
    peer.dc = dc
    dc.onopen = () => {
      this.broadcastState()
    }
    dc.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data))
        if (msg?.t === 'state') {
          peer.state = { mic: !!msg.mic, cam: !!msg.cam, screen: !!msg.screen }
          this.changed()
        }
      } catch { /* ignore malformed */ }
    }
  }

  private onConnectionState(peer: Peer) {
    if (peer.closed) return
    const s = peer.pc.connectionState
    if (s === 'connected') {
      peer.connection = 'connected'
      peer.restarts = 0
      if (peer.reconnectTimer) { clearTimeout(peer.reconnectTimer); peer.reconnectTimer = null }
      void this.tuneSenders(peer)
      void this.detectRelay(peer)
    } else if (s === 'disconnected') {
      peer.connection = 'reconnecting'
      if (!peer.reconnectTimer) {
        peer.reconnectTimer = setTimeout(() => {
          peer.reconnectTimer = null
          if (peer.pc.connectionState !== 'connected') void this.restartIce(peer)
        }, RECONNECT_GRACE_MS)
      }
    } else if (s === 'failed') {
      peer.connection = peer.restarts < MAX_ICE_RESTARTS ? 'reconnecting' : 'failed'
      void this.restartIce(peer)
    }
    this.changed()
  }

  private async restartIce(peer: Peer) {
    // Only the offerer restarts, so both sides never restart at once.
    if (!peer.initiator || peer.closed || peer.restarts >= MAX_ICE_RESTARTS) return
    peer.restarts++
    try {
      await peer.pc.setLocalDescription(await peer.pc.createOffer({ iceRestart: true }))
      await this.opts.signaling.send(peer.remote, { t: 'offer', sdp: peer.pc.localDescription!.sdp, restart: true })
    } catch (e) {
      console.warn('[calls] ICE restart failed', e)
    }
  }

  private async tuneSenders(peer: Peer) {
    const max = this.opts.maxVideoBitrate
    if (!max) return
    for (const t of peer.pc.getTransceivers()) {
      if (t.receiver.track.kind !== 'video') continue
      const sender = t.sender
      try {
        const params = sender.getParameters()
        if (!params.encodings?.length) params.encodings = [{}]
        params.encodings[0].maxBitrate = max
        await sender.setParameters(params)
      } catch { /* not supported before the first negotiation on some browsers */ }
    }
  }

  private async detectRelay(peer: Peer) {
    try {
      const stats = await peer.pc.getStats()
      let pairId: string | undefined
      stats.forEach((r: any) => { if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId })
      stats.forEach((r: any) => {
        if (!pairId && r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) pairId = r.id
      })
      const pair: any = pairId && stats.get(pairId)
      const localCand: any = pair && stats.get(pair.localCandidateId)
      const remoteCand: any = pair && stats.get(pair.remoteCandidateId)
      peer.relayed = localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay'
      this.changed()
    } catch { /* stats are best effort */ }
  }

  // ── Speaking indicators ───────────────────────────────────────────────────

  private setupLocalAnalyser() {
    const track = this.local.stream.getAudioTracks()[0]
    if (!track || typeof AudioContext === 'undefined') return
    try {
      this.audioCtx = new AudioContext()
      const src = this.audioCtx.createMediaStreamSource(new MediaStream([track]))
      this.analyser = this.audioCtx.createAnalyser()
      this.analyser.fftSize = 512
      src.connect(this.analyser)
    } catch { this.analyser = null }
  }

  private pollSpeaking() {
    let dirty = false
    if (this.analyser) {
      if (this.audioCtx?.state === 'suspended') this.audioCtx.resume().catch(() => {})
      const buf = new Float32Array(this.analyser.fftSize)
      this.analyser.getFloatTimeDomainData(buf)
      let sum = 0
      for (const v of buf) sum += v * v
      const speaking = this.local.mic && Math.sqrt(sum / buf.length) > SPEAKING_LEVEL / 2
      if (speaking !== this.local.speaking) { this.local.speaking = speaking; dirty = true }
    }
    const now = performance.now()
    const wall = Date.now()
    for (const p of this.peers.values()) {
      const rx = p.pc.getReceivers().find((r) => r.track.kind === 'audio')
      const src = rx?.getSynchronizationSources?.()[0]
      // Browsers disagree on the clock behind `timestamp` (performance vs. wall time).
      const fresh = !!src && (Math.abs(now - src.timestamp) < 1000 || Math.abs(wall - src.timestamp) < 1000)
      const speaking = p.state.mic && fresh && (src!.audioLevel ?? 0) > SPEAKING_LEVEL
      if (speaking !== p.speaking) { p.speaking = speaking; dirty = true }
    }
    if (dirty) this.changed()
  }

  private reportError(e: unknown, message: string) {
    console.error('[calls]', message, e)
    this.opts.onError?.(message, e)
  }
}
