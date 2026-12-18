"use client"

import { useState, useRef, useEffect } from "react"
import { Paperclip, Smile, Mic, SendHorizonal, X, Trash2, Reply } from "lucide-react"
import { cn } from "@/lib/utils"
import data from '@emoji-mart/data'
import toast from "react-hot-toast"
import Picker from '@emoji-mart/react'

interface ChatInputProps {
  onSend: (message: string, file?: File | null, waveform?: number[]) => void
  disabled?: boolean
  replyingTo?: any
  onCancelReply?: () => void
}

export function ChatInput({ onSend, disabled, replyingTo, onCancelReply }: ChatInputProps) {
  const [message, setMessage] = useState("")
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const [pickerPos, setPickerPos] = useState<{ bottom: number; right: number } | null>(null)

  // Audio recording states
  const [isRecording, setIsRecording] = useState(false)
  const [recordingTime, setRecordingTime] = useState(0)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null)

  // Audio visualization states
  const waveformRef = useRef<number[]>([])
  const audioContextRef = useRef<AudioContext | null>(null)
  const analyserIntervalRef = useRef<NodeJS.Timeout | null>(null)
  const isCancelledRef = useRef(false)
  const mimeTypeRef = useRef<string>('audio/webm')

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const emojiPickerRef = useRef<HTMLDivElement>(null)
  const emojiButtonRef = useRef<HTMLButtonElement>(null)

  // Close emoji picker when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node) &&
        emojiButtonRef.current && !emojiButtonRef.current.contains(e.target as Node)
      ) {
        setShowEmojiPicker(false)
      }
    }
    if (showEmojiPicker) document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showEmojiPicker])

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto"
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 150)}px`
    }
  }, [message])

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current)
      if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
        mediaRecorderRef.current.stop()
      }
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        audioContextRef.current.close().catch(() => { })
      }
      if (analyserIntervalRef.current) clearInterval(analyserIntervalRef.current)
    }
  }, [])

  const handleSend = () => {
    const trimmed = message.trim()
    if (!trimmed && !selectedFile) return
    onSend(trimmed, selectedFile)
    setMessage("")
    setSelectedFile(null)
    setShowEmojiPicker(false)
    textareaRef.current?.focus()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleAttachmentClick = () => {
    fileInputRef.current?.click()
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      // Validate file size (max 20MB)
      if (file.size > 20 * 1024 * 1024) {
        toast.error("Files must be under 20 MB")
        return
      }
      setSelectedFile(file)
    }
  }

  const clearFile = () => {
    setSelectedFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ""
  }

  // ---------------------------------------------------------------------------
  // WAV encoding helper — converts any decoded AudioBuffer to a 16-bit PCM WAV
  // blob that is universally playable on iOS, Android, Chrome, and Firefox.
  // ---------------------------------------------------------------------------
  const audioBufferToWav = (buffer: AudioBuffer): Blob => {
    const numChannels = 1 // force mono for smaller voice messages
    const sampleRate = buffer.sampleRate // use exact rate — capping causes slowdown
    const numSamples = buffer.length
    const byteLength = 44 + numSamples * numChannels * 2
    const out = new DataView(new ArrayBuffer(byteLength))

    const writeStr = (offset: number, str: string) =>
      str.split('').forEach((c, i) => out.setUint8(offset + i, c.charCodeAt(0)))

    writeStr(0, 'RIFF')
    out.setUint32(4, byteLength - 8, true)
    writeStr(8, 'WAVE')
    writeStr(12, 'fmt ')
    out.setUint32(16, 16, true)          // subchunk1 size
    out.setUint16(20, 1, true)           // PCM
    out.setUint16(22, numChannels, true)
    out.setUint32(24, sampleRate, true)
    out.setUint32(28, sampleRate * numChannels * 2, true) // byte rate
    out.setUint16(32, numChannels * 2, true) // block align
    out.setUint16(34, 16, true)          // bits per sample
    writeStr(36, 'data')
    out.setUint32(40, numSamples * numChannels * 2, true)

    // Mix all channels down to mono and write samples
    let offset = 44
    const ch0 = buffer.getChannelData(0)
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null
    for (let i = 0; i < numSamples; i++) {
      const sample = ch1 ? (ch0[i] + ch1[i]) / 2 : ch0[i]
      const int16 = Math.max(-1, Math.min(1, sample)) * 0x7FFF
      out.setInt16(offset, int16, true)
      offset += 2
    }
    return new Blob([out.buffer], { type: 'audio/wav' })
  }

  // --- Voice Recording Logic ---

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })

      // Setup audio analyzer for generating the dynamic equalizer waveform
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)()
      audioContextRef.current = audioCtx
      const analyser = audioCtx.createAnalyser()
      analyser.fftSize = 256
      const source = audioCtx.createMediaStreamSource(stream)
      source.connect(analyser)

      const dataArray = new Uint8Array(analyser.frequencyBinCount)
      waveformRef.current = []

      // Sample volume every 50ms
      analyserIntervalRef.current = setInterval(() => {
        analyser.getByteFrequencyData(dataArray)
        let sum = 0
        for (let i = 0; i < dataArray.length; i++) {
          sum += dataArray[i]
        }
        let average = sum / dataArray.length
        // Normalize roughly between 0.1 and 1.0 (average usually peaks around 150ish)
        let normalized = Math.min((average / 150) + 0.1, 1.0)
        waveformRef.current.push(normalized)
      }, 50)

      // Pick the best supported MIME type (webm for Chrome/Android, mp4 for iOS Safari)
      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
      const supportedMime = preferredTypes.find(t => MediaRecorder.isTypeSupported(t)) || ''
      mimeTypeRef.current = supportedMime

      const mediaRecorder = new MediaRecorder(stream, supportedMime ? { mimeType: supportedMime } : undefined)
      mediaRecorderRef.current = mediaRecorder
      audioChunksRef.current = []

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          audioChunksRef.current.push(e.data)
        }
      }

      mediaRecorder.onstop = async () => {
        // Stop all tracks to release the mic
        stream.getTracks().forEach((track) => track.stop())

        // Stop AudioContext analysis
        if (analyserIntervalRef.current) clearInterval(analyserIntervalRef.current)
        if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
          audioContextRef.current.close().catch(() => { })
        }

        // Only send if not cancelled
        if (!isCancelledRef.current && audioChunksRef.current.length > 0) {
          const mime = mimeTypeRef.current || 'audio/webm'
          const rawWaveform = waveformRef.current
          const finalWaveform = downsampleWaveform(rawWaveform, 40)

          try {
            // Decode the recorded blob and re-encode as WAV so it plays on
            // ALL platforms (iOS cannot play audio/webm from other senders)
            const originalBlob = new Blob(audioChunksRef.current, { type: mime })
            const arrayBuffer = await originalBlob.arrayBuffer()
            const decodeCtx = new (window.AudioContext || (window as any).webkitAudioContext)()
            const audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer)
            decodeCtx.close()
            const wavBlob = audioBufferToWav(audioBuffer)
            const audioFile = new File([wavBlob], `VoiceMessage_${Date.now()}.wav`, { type: 'audio/wav' })
            onSend("", audioFile, finalWaveform)
          } catch (err) {
            // Fallback: upload in native format if WAV conversion fails
            console.warn('WAV conversion failed, uploading native format:', err)
            const ext = mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : 'webm'
            const audioBlob = new Blob(audioChunksRef.current, { type: mime })
            const audioFile = new File([audioBlob], `VoiceMessage_${Date.now()}.${ext}`, { type: mime })
            onSend("", audioFile, finalWaveform)
          }
        }
        audioChunksRef.current = []
        waveformRef.current = []
        isCancelledRef.current = false
      }

      mediaRecorder.start()
      setIsRecording(true)
      setRecordingTime(0)

      timerIntervalRef.current = setInterval(() => {
        setRecordingTime((prev) => prev + 1)
      }, 1000)

    } catch (err) {
      console.error("Microphone access denied or error:", err)
      toast.error("Could not access the microphone")
    }
  }

  // Helper to squish any number of recorded volume samples into precisely <targetLength> bars
  const downsampleWaveform = (data: number[], targetLength: number = 40) => {
    if (data.length === 0) return Array(targetLength).fill(0.1)
    if (data.length <= targetLength) {
      const result = [...data]
      while (result.length < targetLength) result.push(0.1)
      return result
    }
    const blockSize = data.length / targetLength
    const result = []
    for (let i = 0; i < targetLength; i++) {
      const start = Math.floor(i * blockSize)
      const end = Math.floor((i + 1) * blockSize)
      let sum = 0
      for (let j = start; j < end; j++) {
        sum += data[j]
      }
      result.push(sum / (end - start))
    }
    return result
  }

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === "recording") {
      mediaRecorderRef.current.stop()
    }
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current)
    setIsRecording(false)
  }

  const cancelRecording = () => {
    // Set the flag BEFORE stop() so onstop skips sending
    // (ondataavailable fires one last time after stop(), so clearing chunks isn't enough)
    isCancelledRef.current = true
    stopRecording()
  }

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60).toString().padStart(2, "0")
    const s = (seconds % 60).toString().padStart(2, "0")
    return `${m}:${s}`
  }

  const hasContent = message.trim().length > 0 || selectedFile !== null

  return (
    <footer className="border-t border-border bg-card px-3 py-2.5 md:px-4 lg:px-8 flex flex-col gap-2">
      {/* Reply preview (Telegram-style bar above the composer) */}
      {replyingTo && (
        <div className="mx-auto flex w-full max-w-[1200px] items-center gap-3 px-1 animate-in slide-in-from-bottom-1 fade-in duration-150">
          <Reply className="size-5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1 border-l-2 border-primary pl-2.5">
            <p className="truncate text-[13px] font-semibold text-primary">
              {replyingTo.senderId === 'me' ? 'Reply to yourself' : `Reply to ${replyingTo.senderName || 'User'}`}
            </p>
            <p className="truncate text-[13px] text-muted-foreground">
              {replyingTo.text || (replyingTo.fileUrl ? (replyingTo.fileType?.startsWith('audio/') ? '🎤 Voice message' : '📎 Attachment') : 'Message')}
            </p>
          </div>
          <button onClick={onCancelReply} title="Cancel reply" aria-label="Cancel reply"
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
            <X className="size-5" />
          </button>
        </div>
      )}

      {/* Attachment preview */}
      {selectedFile && (
        <div className="mx-auto flex w-full max-w-[1200px] items-center gap-3 px-1 animate-in slide-in-from-bottom-1 fade-in duration-150">
          <Paperclip className="size-5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1 border-l-2 border-primary pl-2.5">
            <p className="truncate text-[13px] font-semibold text-primary">{selectedFile.name}</p>
            <p className="text-[13px] text-muted-foreground">
              {selectedFile.size < 1024 * 1024 ? `${(selectedFile.size / 1024).toFixed(1)} KB` : `${(selectedFile.size / 1024 / 1024).toFixed(2)} MB`}
            </p>
          </div>
          <button onClick={clearFile} title="Remove attachment" aria-label="Remove attachment"
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
            <X className="size-5" />
          </button>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-[1200px] items-end gap-2">
        {isRecording ? (
          // --- RECORDING UI ---
          <div className="flex w-full items-center justify-between rounded-full bg-secondary px-4 py-2 h-[50px] animate-in fade-in slide-in-from-right-4 duration-300">
            <div className="flex items-center gap-3">
              <div className="size-3 rounded-full bg-destructive animate-pulse" />
              <span className="font-mono text-sm font-medium tabular-nums text-secondary-foreground">
                {formatTime(recordingTime)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={cancelRecording}
                className="flex size-9 items-center justify-center rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
                aria-label="Cancel recording"
              >
                <Trash2 className="size-4" />
              </button>
              <button
                onClick={stopRecording}
                className="flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md hover:bg-primary/90 transition-colors"
                aria-label="Send voice message"
              >
                <SendHorizonal className="size-4" />
              </button>
            </div>
          </div>
        ) : (
          // --- STANDARD UI ---
          <>
            {/* Attachment */}
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              className="hidden"
              accept="image/*,video/*,audio/*,application/pdf"
            />
            <button
              onClick={handleAttachmentClick}
              disabled={disabled}
              className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
              aria-label="Attach file"
            >
              <Paperclip className="size-5" />
            </button>

            {/* Text area */}
            <div className="relative flex min-w-0 flex-1 items-end rounded-2xl bg-secondary">
              <textarea
                ref={textareaRef}
                rows={1}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={disabled}
                placeholder={disabled ? "Uploading attachment..." : "Message"}
                className="max-h-[150px] min-h-[40px] w-full resize-none bg-transparent px-4 py-2.5 text-base md:text-sm text-secondary-foreground placeholder:text-muted-foreground outline-none disabled:opacity-50"
              />
              {/* Emoji Picker — rendered at fixed position to escape overflow-hidden parents */}
              {showEmojiPicker && pickerPos && (
                <div
                  ref={emojiPickerRef}
                  style={{
                    position: 'fixed',
                    bottom: pickerPos.bottom,
                    right: pickerPos.right,
                    zIndex: 9999,
                  }}
                  className="shadow-2xl rounded-xl overflow-hidden"
                >
                  <Picker
                    data={data}
                    onEmojiSelect={(emoji: any) => {
                      const el = textareaRef.current
                      if (!el) {
                        setMessage(prev => prev + emoji.native)
                        return
                      }
                      const start = el.selectionStart ?? message.length
                      const end = el.selectionEnd ?? message.length
                      const newMsg = message.slice(0, start) + emoji.native + message.slice(end)
                      setMessage(newMsg)
                      setTimeout(() => {
                        el.focus()
                        const pos = start + emoji.native.length
                        el.setSelectionRange(pos, pos)
                      }, 0)
                    }}
                    previewPosition="none"
                    skinTonePosition="search"
                    theme="dark"
                  />
                </div>
              )}
              <button
                ref={emojiButtonRef}
                onClick={() => {
                  if (showEmojiPicker) {
                    setShowEmojiPicker(false)
                    return
                  }
                  const rect = emojiButtonRef.current?.getBoundingClientRect()
                  if (rect) {
                    setPickerPos({
                      bottom: window.innerHeight - rect.top + 8,
                      right: window.innerWidth - rect.right,
                    })
                  }
                  setShowEmojiPicker(true)
                }}
                disabled={disabled}
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center transition-colors hover:text-accent-foreground disabled:opacity-50",
                  showEmojiPicker ? "text-primary" : "text-muted-foreground"
                )}
                aria-label="Emoji"
              >
                <Smile className="size-5" />
              </button>
            </div>

            {/* Send / Mic */}
            <button
              onClick={hasContent ? handleSend : startRecording}
              disabled={disabled}
              className={cn(
                "flex size-10 shrink-0 items-center justify-center rounded-full transition-all disabled:opacity-50",
                hasContent
                  ? "bg-primary text-primary-foreground shadow-md hover:opacity-90"
                  : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              )}
              aria-label={hasContent ? "Send message" : "Voice message"}
            >
              {hasContent ? (
                <SendHorizonal className="size-5" />
              ) : (
                <Mic className="size-5" />
              )}
            </button>
          </>
        )}
      </div>
    </footer>
  )
}
