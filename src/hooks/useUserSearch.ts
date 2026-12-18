import { useEffect, useState } from "react"
import { collection, getDocs, query, where, limit } from "firebase/firestore"
import { db } from "../firebase"

export interface FoundUser {
  uid: string
  displayName?: string
  username?: string
  photoURL?: string
  lastSeen?: string
}

/**
 * Live people search (debounced) by @username, display name, exact e-mail or
 * exact phone number. Only public profile fields are returned to the UI —
 * e-mail and phone are used for matching but never displayed.
 */
export function useUserSearch(term: string, currentUid: string | undefined) {
  const [results, setResults] = useState<FoundUser[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    const raw = term.trim().replace(/^@/, "")
    if (raw.length < 2 || !currentUid) {
      setResults([]); setLoading(false); setError(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const timer = setTimeout(async () => {
      const usersRef = collection(db, "users")
      const lower = raw.toLowerCase()
      const capital = raw.charAt(0).toUpperCase() + raw.slice(1)
      const prefix = (field: string, v: string) =>
        getDocs(query(usersRef, where(field, ">=", v), where(field, "<=", v + "\uf8ff"), limit(20)))
      const phones = new Set([raw.replace(/[\s()-]/g, "")])
      phones.forEach(p => { if (/^\d+$/.test(p)) phones.add("+" + p) })

      const settled = await Promise.allSettled([
        prefix("username", lower),
        prefix("username", raw),
        prefix("displayName", raw),
        prefix("displayName", capital),
        prefix("displayName", lower),
        getDocs(query(usersRef, where("email", "==", lower), limit(1))),
        ...Array.from(phones).map(p => getDocs(query(usersRef, where("phone", "==", p), limit(1)))),
      ])
      if (cancelled) return
      const found = new Map<string, FoundUser>()
      let anyOk = false
      for (const r of settled) {
        if (r.status !== "fulfilled") continue
        anyOk = true
        r.value.forEach((d: any) => {
          const u = d.data()
          if (d.id === currentUid || u.status === "banned") return
          found.set(d.id, { uid: d.id, displayName: u.displayName, username: u.username, photoURL: u.photoURL, lastSeen: u.lastSeen })
        })
      }
      setError(!anyOk)
      setResults(Array.from(found.values()))
      setLoading(false)
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [term, currentUid])

  return { results, loading, error }
}

export const nameOf = (u: { displayName?: string; username?: string; name?: string }) =>
  u.displayName || u.name || u.username || "User"
