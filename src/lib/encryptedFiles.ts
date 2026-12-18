/**
 * Encrypted attachments (E2E v3).
 *
 * Upload: the file is encrypted in the browser with a fresh random AES-256-GCM
 * key and stored as opaque `application/octet-stream` under a random name.
 * The download URL, key, IV, real name, type, size and voice waveform travel
 * only inside the encrypted message envelope.
 *
 * Display: the ciphertext is downloaded, decrypted, and shown from a local
 * blob: URL (cached for the session).
 */

import { useEffect, useState } from 'react'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'
import { storage } from '../firebase'
import { encryptFile, decryptFile } from './e2e'

export interface FileMeta {
  url: string
  name?: string
  type?: string
  size?: number
  /** Present for encrypted files; absent for legacy plaintext uploads. */
  key?: string
  iv?: string
  /** Voice-message waveform. */
  wf?: number[]
}

export async function encryptAndUpload(file: File, chatId: string): Promise<FileMeta> {
  const { blob, secret } = await encryptFile(await file.arrayBuffer())
  const objectRef = ref(storage, `attachments/${chatId}/${crypto.randomUUID()}`)
  const up = await uploadBytes(objectRef, blob, { contentType: 'application/octet-stream' })
  return { url: await getDownloadURL(up.ref), name: file.name, type: file.type, size: file.size, ...secret }
}

const cache = new Map<string, Promise<string>>()

/** A URL the browser can display: blob: for encrypted files, the original otherwise. */
export function loadFileSrc(meta: FileMeta): Promise<string> {
  if (!meta.key || !meta.iv) return Promise.resolve(meta.url)
  let p = cache.get(meta.url)
  if (!p) {
    p = fetch(meta.url)
      .then(r => { if (!r.ok) throw new Error(`download failed (${r.status})`); return r.arrayBuffer() })
      .then(buf => decryptFile(buf, { key: meta.key!, iv: meta.iv! }))
      .then(plain => URL.createObjectURL(new Blob([plain], { type: meta.type || 'application/octet-stream' })))
    p.catch(() => cache.delete(meta.url))
    cache.set(meta.url, p)
  }
  return p
}

export async function loadFileBlob(meta: FileMeta): Promise<Blob> {
  return (await fetch(await loadFileSrc(meta))).blob()
}

/** Display URL for a message's attachment (undefined while decrypting). */
export function useFileSrc(m: { fileUrl?: string; fileEnc?: FileMeta } | null | undefined): { src?: string; failed: boolean } {
  const enc = m?.fileEnc
  const plain = !enc?.key ? (enc?.url || m?.fileUrl) : undefined
  const [state, setState] = useState<{ src?: string; failed: boolean }>({ src: plain, failed: false })
  useEffect(() => {
    if (!enc?.key) { setState({ src: plain, failed: false }); return }
    let alive = true
    setState({ src: undefined, failed: false })
    loadFileSrc(enc)
      .then(src => { if (alive) setState({ src, failed: false }) })
      .catch(err => { console.warn('[e2e] attachment could not be decrypted', err); if (alive) setState({ src: undefined, failed: true }) })
    return () => { alive = false }
  }, [enc?.url, enc?.key, plain])
  return state
}
