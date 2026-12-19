import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown, Lock, Mic, MicOff, Phone, PhoneOff, ScreenShare, ScreenShareOff, SwitchCamera, Users, Video, VideoOff, Volume2, X,
} from 'lucide-react'
import { useCall, type Participant } from '../contexts/CallContext'
import { useLanguage } from '../contexts/LanguageContext'
import { platform } from '../lib/platform'
import { cn } from '@/lib/utils'

// ─── Small building blocks ───────────────────────────────────────────────────

function VideoView({ stream, mirror, className, contain }: { stream: MediaStream; mirror?: boolean; className?: string; contain?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.srcObject = stream
    el.play().catch(() => {})
  }, [stream])
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted // audio plays from CallProvider's <audio> elements
      className={cn('h-full w-full', contain ? 'object-contain' : 'object-cover', mirror && '-scale-x-100', className)}
    />
  )
}

function hasVideo(p?: Participant | null): boolean {
  return !!p && p.cam && !!p.stream?.getVideoTracks().some((t) => t.readyState === 'live')
}

function Avatar({ name, photoURL, size, className }: { name: string; photoURL: string | null; size: number; className?: string }) {
  const initials = (name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()
  return (
    <div
      className={cn('flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 font-semibold text-white', className)}
      style={{ width: size, height: size, fontSize: size * 0.36 }}
    >
      {photoURL ? <img src={photoURL} alt="" className="h-full w-full object-cover" draggable={false} /> : initials}
    </div>
  )
}

function ControlButton({ icon, label, onClick, active, danger, accept, big }: {
  icon: React.ReactNode; label: string; onClick: () => void; active?: boolean; danger?: boolean; accept?: boolean; big?: boolean
}) {
  return (
    <button onClick={onClick} className="group flex w-[72px] flex-col items-center gap-1.5 select-none" aria-label={label}>
      <span
        className={cn(
          'flex items-center justify-center rounded-full transition-all active:scale-95',
          big ? 'size-[68px]' : 'size-14',
          danger ? 'bg-[#f2474b] text-white hover:bg-[#ff5a5e]'
            : accept ? 'bg-[#3fc35a] text-white hover:bg-[#4fd36a]'
              : active ? 'bg-white text-[#17212b] hover:bg-white/90'
                : 'bg-white/15 text-white backdrop-blur-md hover:bg-white/25',
        )}
      >
        {icon}
      </span>
      <span className="text-[12px] leading-tight text-white/85">{label}</span>
    </button>
  )
}

type Tr = (en: string, ru: string) => string

function useTr(): Tr {
  const { lang } = useLanguage() as any
  const ru = lang === 'RU'
  return (en: string, rus: string) => (ru ? rus : en)
}

// ─── Main screen ─────────────────────────────────────────────────────────────

export function CallScreen() {
  const call = useCall()
  const tr = useTr()
  const { callStatus, callData, isMinimized } = call

  if (callStatus === 'idle' || !callData) return <GroupInviteCard />
  if (isMinimized) return null

  return (
    <div className="fixed inset-0 z-[100] flex flex-col overflow-hidden bg-[#0e1621] text-white animate-in fade-in duration-200">
      {callData.isGroup ? <GroupCall tr={tr} /> : <DirectCall tr={tr} />}
    </div>
  )
}

// ─── 1:1 ─────────────────────────────────────────────────────────────────────

function DirectCall({ tr }: { tr: Tr }) {
  const c = useCall()
  const { callStatus, callData, participants, endReason } = c
  const [showKey, setShowKey] = useState(false)
  const [swap, setSwap] = useState(false)
  const remote = participants.find((p) => !p.isLocal) || null
  const me = participants.find((p) => p.isLocal) || null
  const remoteVideo = hasVideo(remote)
  const localVideo = !!c.localPreview && c.camOn
  const incoming = callStatus === 'ringing' && callData!.type === 'incoming'
  const isVideoCall = callData!.callType === 'video'

  let status: string
  if (callStatus === 'ended') status = endReason ? translateReason(endReason, tr) : tr('Call ended', 'Звонок завершён')
  else if (incoming) status = isVideoCall ? tr('Incoming video call', 'Входящий видеозвонок') : tr('Incoming call', 'Входящий звонок')
  else if (callStatus === 'ringing') status = tr('Ringing…', 'Вызов…')
  else if (callStatus === 'connecting') status = tr('Connecting…', 'Соединение…')
  else if (remote?.connection === 'reconnecting') status = tr('Reconnecting…', 'Переподключение…')
  else status = c.formatDuration(c.callDuration)

  // Big view: the other person's video (or yours when swapped); small: the other one.
  const meVideo = localVideo && me ? { ...me, stream: c.localPreview } : null
  const remoteV = remoteVideo ? remote : null
  const big = swap ? (meVideo || remoteV) : (remoteV || null)
  const small = big === remoteV ? meVideo : big === meVideo ? remoteV : meVideo

  return (
    <>
      {/* Background: video, or a soft blurred avatar like Telegram */}
      {big && big.stream ? (
        <div className="absolute inset-0 bg-black">
          <VideoView stream={big.stream} mirror={big.isLocal && !c.screenOn} contain={big.screen} />
        </div>
      ) : (
        <div className="absolute inset-0 bg-gradient-to-b from-[#20354d] via-[#162638] to-[#0e1621]">
          {callData!.callerPhotoURL && (
            <img src={callData!.callerPhotoURL} alt="" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-25 blur-3xl" />
          )}
        </div>
      )}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-black/50 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-black/60 to-transparent" />

      {/* Top bar */}
      <div className="relative z-10 flex items-center justify-between px-3 pt-[max(env(safe-area-inset-top),12px)]">
        <button onClick={() => c.setIsMinimized(true)} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10" aria-label={tr('Minimize', 'Свернуть')}>
          <ChevronDown className="size-6" />
        </button>
        <button
          onClick={() => c.emojiKey && setShowKey(true)}
          className="flex items-center gap-1.5 rounded-full bg-black/25 px-3 py-1.5 text-[13px] backdrop-blur-md hover:bg-black/35"
        >
          <Lock className="size-3.5" />
          {c.emojiKey ? <span className="tracking-[0.2em]">{c.emojiKey.join('')}</span> : <span>{tr('End-to-end encrypted', 'Сквозное шифрование')}</span>}
        </button>
        <div className="size-10" />
      </div>

      {/* Name + status: over the avatar, or compact over video */}
      {big ? (
        <div className="relative z-10 mt-2 text-center">
          <div className="text-lg font-semibold drop-shadow">{callData!.callerName}</div>
          <div className="text-sm text-white/80 drop-shadow">{status}</div>
        </div>
      ) : (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-5 px-6 pb-10">
          <div className="relative">
            {(callStatus === 'ringing' || callStatus === 'connecting') && (
              <>
                <span className="absolute inset-0 animate-ping rounded-full bg-white/10 [animation-duration:2s]" />
                <span className="absolute -inset-4 rounded-full border border-white/10" />
              </>
            )}
            <div className={cn('rounded-full transition-shadow', remote?.speaking && 'shadow-[0_0_0_4px_rgba(255,255,255,0.35)]')}>
              <Avatar name={callData!.callerName} photoURL={callData!.callerPhotoURL} size={136} />
            </div>
          </div>
          <div className="text-center">
            <div className="text-[26px] font-semibold leading-tight">{callData!.callerName}</div>
            <div className="mt-1 text-[15px] text-white/75">{status}</div>
          </div>
          {remote && !remote.mic && callStatus === 'connected' && (
            <div className="flex items-center gap-1.5 rounded-full bg-black/30 px-3 py-1 text-[13px] text-white/85">
              <MicOff className="size-3.5" /> {tr(`${callData!.callerName}'s microphone is off`, 'Микрофон собеседника выключен')}
            </div>
          )}
        </div>
      )}

      {big && <div className="flex-1" />}

      {/* Picture-in-picture (tap to swap) */}
      {small && small.stream && (
        <button
          onClick={() => setSwap((s) => !s)}
          className="absolute bottom-40 right-4 z-20 h-44 w-28 overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-white/15 md:bottom-36 md:h-48 md:w-36"
        >
          <VideoView stream={small.stream} mirror={small.isLocal && !c.screenOn} />
        </button>
      )}

      {/* Controls */}
      <div className="relative z-10 pb-[max(env(safe-area-inset-bottom),24px)] pt-4">
        {callStatus === 'ended' ? (
          <div className="h-[92px]" />
        ) : incoming ? (
          <div className="flex items-start justify-center gap-16">
            <ControlButton big danger icon={<PhoneOff className="size-7" />} label={tr('Decline', 'Отклонить')} onClick={() => c.endCall()} />
            <ControlButton big accept icon={isVideoCall ? <Video className="size-7" /> : <Phone className="size-7" />} label={tr('Accept', 'Принять')} onClick={() => c.answerCall()} />
          </div>
        ) : (
          <MediaControls tr={tr} />
        )}
      </div>

      {showKey && c.emojiKey && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm" onClick={() => setShowKey(false)}>
          <div className="w-full max-w-xs rounded-3xl bg-[#17212b] p-6 text-center shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="text-[44px] tracking-[0.15em]">{c.emojiKey.join('')}</div>
            <div className="mt-3 text-base font-semibold">{tr('This call is end-to-end encrypted', 'Звонок защищён сквозным шифрованием')}</div>
            <p className="mt-2 text-sm text-white/70">
              {tr(`If ${callData!.callerName} sees the same emoji, nobody can listen in on this call.`,
                'Если собеседник видит те же эмодзи, никто не может подслушать этот звонок.')}
            </p>
            <button onClick={() => setShowKey(false)} className="mt-5 w-full rounded-xl bg-white/10 py-2.5 text-sm font-medium hover:bg-white/15">OK</button>
          </div>
        </div>
      )}
    </>
  )
}

function translateReason(reason: string, tr: Tr): string {
  const map: Record<string, string> = {
    'Call ended': 'Звонок завершён', 'Call declined': 'Звонок отклонён', 'Line busy': 'Линия занята',
    'No answer': 'Нет ответа', 'Call canceled': 'Звонок отменён',
  }
  return tr(reason, map[reason] || reason)
}

function MediaControls({ tr, compact }: { tr: Tr; compact?: boolean }) {
  const c = useCall()
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  const [speaker, setSpeaker] = useState(c.callData?.callType === 'video')
  return (
    <div className={cn('mx-auto flex max-w-md flex-wrap items-start justify-center', compact ? 'gap-2' : 'gap-3 sm:gap-5')}>
      {platform.canSwitchSpeaker() && (
        <ControlButton
          active={speaker}
          icon={<Volume2 className="size-6" />}
          label={tr('Speaker', 'Динамик')}
          onClick={() => { platform.setSpeaker(!speaker); setSpeaker(!speaker) }}
        />
      )}
      <ControlButton
        active={c.camOn && !c.screenOn}
        icon={c.camOn && !c.screenOn ? <Video className="size-6" /> : <VideoOff className="size-6" />}
        label={tr('Video', 'Видео')}
        onClick={() => c.toggleCam()}
      />
      {mobile && c.camOn && !c.screenOn && (
        <ControlButton icon={<SwitchCamera className="size-6" />} label={tr('Flip', 'Камера')} onClick={() => c.flipCamera()} />
      )}
      {platform.canShareScreen() && (
        <ControlButton
          active={c.screenOn}
          icon={c.screenOn ? <ScreenShareOff className="size-6" /> : <ScreenShare className="size-6" />}
          label={tr('Screen', 'Экран')}
          onClick={() => c.toggleScreen()}
        />
      )}
      <ControlButton
        active={!c.micOn}
        icon={c.micOn ? <Mic className="size-6" /> : <MicOff className="size-6" />}
        label={c.micOn ? tr('Mute', 'Микрофон') : tr('Unmute', 'Включить')}
        onClick={() => c.toggleMic()}
      />
      <ControlButton danger icon={<PhoneOff className="size-6" />} label={c.callData?.isGroup ? tr('Leave', 'Выйти') : tr('End', 'Завершить')} onClick={() => c.endCall()} />
    </div>
  )
}

// ─── Group ───────────────────────────────────────────────────────────────────

function GroupCall({ tr }: { tr: Tr }) {
  const c = useCall()
  const { participants, callData, callStatus } = c
  const [pinned, setPinned] = useState<string | null>(null)
  const pinnedP = participants.find((p) => p.uid === pinned) || null
  const shown = pinnedP ? [pinnedP] : participants
  const n = shown.length
  const cols = n <= 1 ? 'grid-cols-1' : n <= 4 ? 'grid-cols-2' : 'grid-cols-2 md:grid-cols-3'
  const alone = participants.length <= 1

  return (
    <>
      <div className="flex items-center gap-2 px-3 pb-2 pt-[max(env(safe-area-inset-top),12px)]">
        <button onClick={() => c.setIsMinimized(true)} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10" aria-label={tr('Minimize', 'Свернуть')}>
          <ChevronDown className="size-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[17px] font-semibold">{callData!.groupName || callData!.callerName}</div>
          <div className="flex items-center gap-1.5 text-[13px] text-white/60">
            <Lock className="size-3" />
            {callStatus === 'connecting'
              ? tr('Connecting…', 'Соединение…')
              : `${participants.length} ${tr(participants.length === 1 ? 'participant' : 'participants', 'участн.')} · ${c.formatDuration(c.callDuration)}`}
          </div>
        </div>
      </div>

      <div className="relative flex-1 overflow-y-auto px-2 pb-2">
        {alone && callStatus === 'connected' && (
          <div className="pointer-events-none absolute inset-x-0 bottom-6 z-10 text-center text-sm text-white/60">
            <Users className="mx-auto mb-2 size-7 opacity-60" />
            {tr('Waiting for others to join…', 'Ждём остальных участников…')}
          </div>
        )}
        <div className={cn('mx-auto grid h-full auto-rows-fr gap-2', cols, n === 1 && 'max-w-3xl')}>
          {shown.map((p) => (
            <Tile key={p.uid} p={p} tr={tr} onClick={() => setPinned(pinned === p.uid ? null : p.uid)} mirror={p.isLocal && !c.screenOn} />
          ))}
        </div>
      </div>

      <div className="pb-[max(env(safe-area-inset-bottom),20px)] pt-3">
        <MediaControls tr={tr} compact />
      </div>
    </>
  )
}

function Tile({ p, tr, onClick, mirror }: { p: Participant; tr: Tr; onClick: () => void; mirror: boolean }) {
  const video = hasVideo(p)
  return (
    <button
      onClick={onClick}
      className={cn(
        'relative min-h-[140px] overflow-hidden rounded-2xl bg-[#1c2733] text-left transition-shadow',
        p.speaking ? 'ring-[3px] ring-[#4ade80]' : 'ring-0',
      )}
    >
      {video && p.stream ? (
        <VideoView stream={p.stream} mirror={mirror} contain={p.screen} />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <Avatar name={p.name} photoURL={p.photoURL} size={84} className={cn(p.speaking && 'shadow-[0_0_0_4px_rgba(74,222,128,0.45)]')} />
        </div>
      )}
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/70 to-transparent px-3 pb-2 pt-6 text-[13px] font-medium">
        {!p.mic && <MicOff className="size-3.5 text-[#f2474b]" />}
        <span className="truncate">{p.isLocal ? tr('You', 'Вы') : p.name}</span>
        {p.screen && <ScreenShare className="ml-auto size-3.5 text-white/70" />}
      </div>
      {!p.isLocal && p.connection !== 'connected' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/50 text-sm text-white/80">
          {p.connection === 'failed' ? tr('Connection failed', 'Нет соединения') : p.connection === 'reconnecting' ? tr('Reconnecting…', 'Переподключение…') : tr('Connecting…', 'Соединение…')}
        </div>
      )}
    </button>
  )
}

// ─── "Voice chat started" card (group calls don't ring) ──────────────────────

function GroupInviteCard() {
  const c = useCall()
  const tr = useTr()
  const g = c.groupInvite
  const video = g?.callType === 'video'
  const count = g?.joined.length ?? 0
  const label = useMemo(() => (video ? tr('Video chat', 'Видеочат') : tr('Voice chat', 'Голосовой чат')), [video, tr])
  if (!g) return null
  return (
    <div className="fixed left-1/2 top-3 z-[100] w-[min(92vw,380px)] -translate-x-1/2 animate-in slide-in-from-top-4 fade-in duration-300">
      <div className="flex items-center gap-3 rounded-2xl border border-border/60 bg-card p-3 text-foreground shadow-2xl">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[#3fc35a] text-white">
          {video ? <Video className="size-5" /> : <Phone className="size-5" />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{g.groupName}</div>
          <div className="truncate text-[13px] text-muted-foreground">
            {label} · {g.callerName}{count > 1 ? ` +${count - 1}` : ''}
          </div>
        </div>
        <button onClick={() => c.joinGroupCall(g.callId)} className="rounded-full bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90">
          {tr('Join', 'Войти')}
        </button>
        <button onClick={c.dismissGroupInvite} className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-accent" aria-label={tr('Dismiss', 'Скрыть')}>
          <X className="size-4" />
        </button>
      </div>
    </div>
  )
}
