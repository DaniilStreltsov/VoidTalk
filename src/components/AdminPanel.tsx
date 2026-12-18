"use client"

/**
 * VoidTalk Admin Panel — all data is live from Firestore.
 *
 * Data protection
 *  • Message content is end-to-end encrypted: admins never see it. The
 *    dashboard only shows anonymous daily totals counted by the backend
 *    (stats/daily_YYYY-MM-DD).
 *  • E-mail addresses / phone numbers are masked in lists; full values only in
 *    the user's detail view.
 *  • Every admin action is written to an append-only audit log (activities).
 *  • Admins can ban/unban users, but not themselves or other admins
 *    (enforced by firestore.rules, not just this UI).
 */

import { ref, uploadBytes, getDownloadURL, deleteObject } from "firebase/storage"
import { auth, db, storage } from "../firebase"
import { onAuthStateChanged, signOut } from "firebase/auth"
import {
  collection, query, onSnapshot, doc, getDoc, updateDoc, addDoc, setDoc, deleteDoc, orderBy, limit,
  serverTimestamp, Timestamp, writeBatch,
} from "firebase/firestore"
import { useEffect, useMemo, useRef, useState } from "react"
import toast from "react-hot-toast"
import { useTheme } from "../contexts/ThemeProvider"
import {
  Search, Menu, X, LayoutDashboard, Megaphone, Users, MessageSquare, Settings, Bell, TrendingUp,
  TrendingDown, Eye, Clock, Plus, Edit, Trash2, Sparkles, Zap, Gift, Play, Image, Video, FileText,
  Send, AlertTriangle, CheckCircle, Activity, Ban, Flag, LogOut, Moon, Sun, UserPlus, Shield,
  Phone, Mic, Lock, Minus,
} from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar"
import { Input } from "../components/ui/input"
import { Badge } from "../components/ui/badge"
import { Button } from "../components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "../components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs"
import { Switch } from "../components/ui/switch"
import { Textarea } from "../components/ui/textarea"
import { Label } from "../components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "../components/ui/alert-dialog"
import { cn } from "../lib/utils"

// ─── Helpers ──────────────────────────────────────────────────────────────────

const PAGE_SIZE = 20
const ONLINE_MS = 5 * 60 * 1000
const INACTIVE_MS = 30 * 24 * 60 * 60 * 1000
const MAX_IMAGE_MB = 10
const MAX_VIDEO_MB = 50
const MAX_TITLE = 100
const MAX_CONTENT = 1000

const REPORT_REASONS: Record<string, string> = {
  spam: "Spam",
  harassment: "Harassment",
  inappropriate: "Inappropriate content",
  scam: "Scam or fraud",
  other: "Other",
}

/** Firestore Timestamp | ISO string | millis → Date */
function toDate(v: any): Date | null {
  if (!v) return null
  if (typeof v.toDate === "function") return v.toDate()
  if (typeof v.seconds === "number") return new Date(v.seconds * 1000)
  const d = new Date(v)
  return isNaN(d.getTime()) ? null : d
}

function timeAgo(d: Date | null): string {
  if (!d) return "never"
  const s = Math.round((Date.now() - d.getTime()) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} d ago`
  return d.toLocaleDateString()
}

function formatDate(d: Date | null): string {
  return d ? d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—"
}

function formatCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M"
  if (n >= 10_000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "K"
  return n.toLocaleString()
}

function maskEmail(email?: string): string {
  if (!email) return ""
  const [user, domain] = email.split("@")
  if (!domain) return "•••"
  return `${user.slice(0, 2)}•••@${domain}`
}

function maskPhone(phone?: string): string {
  if (!phone) return ""
  return phone.length > 4 ? `•••${phone.slice(-4)}` : "•••"
}

/** UTC calendar day "YYYY-MM-DD" — matches the backend's stats buckets. */
function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/** Date → value for <input type="datetime-local"> (local time) */
function toLocalInput(d: Date | null): string {
  if (!d) return ""
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function displayName(u: any): string {
  return u?.displayName || u?.username || u?.phone || "Unknown user"
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((n) => n[0]?.toUpperCase()).join("") || "?"
}

function isAdminUser(u: any): boolean {
  return u?.role === "admin" || u?.type === "admin"
}

type UserState = "online" | "active" | "inactive" | "banned"
function userState(u: any, now: number): UserState {
  if (u.status === "banned") return "banned"
  const seen = toDate(u.lastSeen)?.getTime()
  if (seen && now - seen < ONLINE_MS) return "online"
  if (!seen || now - seen > INACTIVE_MS) return "inactive"
  return "active"
}

type StoryState = "draft" | "scheduled" | "published" | "expired"
function storyState(s: any, now: number): StoryState {
  if (s.status === "draft") return "draft"
  const start = toDate(s.publishAt)?.getTime()
  const end = toDate(s.expiresAt)?.getTime()
  if (end && end <= now) return "expired"
  if (start && start > now) return "scheduled"
  return "published"
}

type ReportStatus = "pending" | "reviewed" | "resolved" | "dismissed"

interface ConfirmState {
  title: string
  description: string
  actionLabel: string
  destructive?: boolean
  onConfirm: () => Promise<void> | void
}

const emptyStoryForm = {
  type: "update",
  title: "",
  content: "",
  mediaType: "image",
  publishAt: "",
  expiresAt: "",
  mediaFile: null as File | null,
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function AdminPanel() {
  const [checkingAuth, setCheckingAuth] = useState(true)
  const [isAdmin, setIsAdmin] = useState(false)
  const [me, setMe] = useState<any>(null)

  const [storiesData, setStoriesData] = useState<any[]>([])
  const [reports, setReports] = useState<any[]>([])
  const [users, setUsers] = useState<any[]>([])
  const [activities, setActivities] = useState<any[]>([])
  const [stats, setStats] = useState<any[]>([])
  const [sysSettings, setSysSettings] = useState<any>({})
  const [now, setNow] = useState(Date.now())

  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [activeSection, setActiveSection] = useState("dashboard")
  // Same theme setting as the messenger (stored on this device).
  const { theme, setTheme } = useTheme()
  const darkMode = theme === "dark" || (theme === "system" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches)
  const setDarkMode = (on: boolean) => setTheme(on ? "dark" : "light")
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [busy, setBusy] = useState(false)

  // Stories
  const [showStoryForm, setShowStoryForm] = useState(false)
  const [editingStory, setEditingStory] = useState<any>(null)
  const [storyForm, setStoryForm] = useState(emptyStoryForm)
  const [storyFilter, setStoryFilter] = useState<"all" | StoryState>("all")
  const [isDragging, setIsDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Users
  const [userSearch, setUserSearch] = useState("")
  const [userFilter, setUserFilter] = useState<"all" | UserState>("all")
  const [userSort, setUserSort] = useState("newest")
  const [userPage, setUserPage] = useState(0)
  const [selectedUser, setSelectedUser] = useState<any>(null)

  // Reports
  const [selectedReport, setSelectedReport] = useState<any>(null)

  // ── Auth: only admins get past this point (and the rules enforce it) ───────
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setIsAdmin(false)
        setCheckingAuth(false)
        return
      }
      try {
        const snap = await getDoc(doc(db, "users", user.uid))
        const data = snap.exists() ? { id: user.uid, ...snap.data() } : null
        setMe(data)
        setIsAdmin(!!data && isAdminUser(data))
      } catch {
        setIsAdmin(false)
      }
      setCheckingAuth(false)
    })
    return () => unsub()
  }, [])

  // ── Live data (admins only) ────────────────────────────────────────────────
  useEffect(() => {
    if (!isAdmin) return
    const onErr = (what: string) => (err: any) => console.error(`[Admin] ${what} listener failed:`, err)
    const unsubs = [
      onSnapshot(collection(db, "stories"), (s) => setStoriesData(s.docs.map((d) => ({ id: d.id, ...d.data() }))), onErr("stories")),
      onSnapshot(collection(db, "reports"), (s) => setReports(s.docs.map((d) => ({ id: d.id, ...d.data() }))), onErr("reports")),
      onSnapshot(collection(db, "users"), (s) => setUsers(s.docs.map((d) => ({ id: d.id, ...d.data() }))), onErr("users")),
      onSnapshot(query(collection(db, "activities"), orderBy("createdAt", "desc"), limit(50)),
        (s) => setActivities(s.docs.map((d) => ({ id: d.id, ...d.data() }))), onErr("activities")),
      onSnapshot(query(collection(db, "stats"), orderBy("date", "desc"), limit(14)),
        (s) => setStats(s.docs.map((d) => ({ id: d.id, ...d.data() }))), onErr("stats")),
      onSnapshot(doc(db, "system", "config"), (d) => setSysSettings(d.exists() ? d.data() : {}), onErr("config")),
    ]
    const tick = setInterval(() => setNow(Date.now()), 30000)
    return () => { unsubs.forEach((u) => u()); clearInterval(tick) }
  }, [isAdmin])

  // ── Derived data ───────────────────────────────────────────────────────────
  const usersById = useMemo(() => {
    const m: Record<string, any> = {}
    users.forEach((u) => { m[u.id] = u })
    return m
  }, [users])

  const userCounts = useMemo(() => {
    const c = { online: 0, activeToday: 0, banned: 0, new7d: 0, prev7d: 0 }
    users.forEach((u) => {
      if (u.status === "banned") c.banned++
      const seen = toDate(u.lastSeen)?.getTime()
      if (seen && now - seen < ONLINE_MS && u.status !== "banned") c.online++
      if (seen && now - seen < 86400000) c.activeToday++
      const created = toDate(u.createdAt)?.getTime()
      if (created && now - created < 7 * 86400000) c.new7d++
      else if (created && now - created < 14 * 86400000) c.prev7d++
    })
    return c
  }, [users, now])

  const statsByDay = useMemo(() => {
    const m: Record<string, any> = {}
    stats.forEach((s) => { if (s.date) m[s.date] = s })
    return m
  }, [stats])
  const todayKey = utcDay(new Date(now))
  const yesterdayKey = utcDay(new Date(now - 86400000))
  const messagesToday = statsByDay[todayKey]?.messages || 0
  const messagesYesterday = statsByDay[yesterdayKey]?.messages || 0
  const last14Days = useMemo(() => {
    return Array.from({ length: 14 }, (_, i) => {
      const key = utcDay(new Date(now - i * 86400000))
      const s = statsByDay[key] || {}
      return { date: key, messages: s.messages || 0, voiceMessages: s.voiceMessages || 0, calls: s.calls || 0 }
    })
  }, [statsByDay, now])
  const totals7d = last14Days.slice(0, 7).reduce(
    (acc, d) => ({ messages: acc.messages + d.messages, voice: acc.voice + d.voiceMessages, calls: acc.calls + d.calls }),
    { messages: 0, voice: 0, calls: 0 },
  )

  const totalStoryViews = storiesData.reduce((sum, s) => sum + (Number(s.views) || 0), 0)
  const liveStories = storiesData.filter((s) => storyState(s, now) === "published").length

  const reportsByStatus = useMemo(() => {
    const sorted = [...reports].sort((a, b) => (toDate(b.timestamp)?.getTime() || 0) - (toDate(a.timestamp)?.getTime() || 0))
    return {
      pending: sorted.filter((r) => (r.status || "pending") === "pending"),
      reviewed: sorted.filter((r) => r.status === "reviewed"),
      resolved: sorted.filter((r) => r.status === "resolved" || r.status === "dismissed"),
    }
  }, [reports])
  const reportCountByEntity = useMemo(() => {
    const m: Record<string, number> = {}
    reports.forEach((r) => { if (r.reportedEntityId) m[r.reportedEntityId] = (m[r.reportedEntityId] || 0) + 1 })
    return m
  }, [reports])

  // Live activity: admin audit log + new sign-ups + new reports, newest first
  const activityFeed = useMemo(() => {
    const items: { id: string; icon: "admin" | "signup" | "report" | "ban"; text: string; at: Date | null }[] = []
    activities.forEach((a) => items.push({
      id: "a_" + a.id, icon: a.type === "user_banned" ? "ban" : "admin",
      text: `${a.actorName || "Admin"}: ${a.message}`, at: toDate(a.createdAt),
    }))
    users.forEach((u) => {
      const at = toDate(u.createdAt)
      if (at && now - at.getTime() < 14 * 86400000) {
        items.push({ id: "u_" + u.id, icon: "signup", text: `${displayName(u)} joined`, at })
      }
    })
    reports.forEach((r) => {
      const at = toDate(r.timestamp)
      if (at && now - at.getTime() < 14 * 86400000) {
        items.push({ id: "r_" + r.id, icon: "report", text: `New report: ${REPORT_REASONS[r.reason] || r.reason}`, at })
      }
    })
    return items.sort((a, b) => (b.at?.getTime() || 0) - (a.at?.getTime() || 0)).slice(0, 30)
  }, [activities, users, reports, now])

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase()
    let list = users.filter((u) => {
      if (userFilter !== "all") {
        const st = userState(u, now)
        if (userFilter === "active" ? !(st === "active" || st === "online") : st !== userFilter) return false
      }
      if (!q) return true
      return [u.displayName, u.username, u.email, u.phone].some((f) => typeof f === "string" && f.toLowerCase().includes(q))
    })
    const created = (u: any) => toDate(u.createdAt)?.getTime() || 0
    const seen = (u: any) => toDate(u.lastSeen)?.getTime() || 0
    list = [...list].sort((a, b) => {
      switch (userSort) {
        case "oldest": return created(a) - created(b)
        case "name": return displayName(a).localeCompare(displayName(b))
        case "lastActive": return seen(b) - seen(a)
        default: return created(b) - created(a)
      }
    })
    return list
  }, [users, userSearch, userFilter, userSort, now])
  const pageCount = Math.max(1, Math.ceil(filteredUsers.length / PAGE_SIZE))
  const currentPage = Math.min(userPage, pageCount - 1)
  const pagedUsers = filteredUsers.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
  useEffect(() => { setUserPage(0) }, [userSearch, userFilter, userSort])

  const filteredStories = useMemo(() => {
    const sorted = [...storiesData].sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0))
    return storyFilter === "all" ? sorted : sorted.filter((s) => storyState(s, now) === storyFilter)
  }, [storiesData, storyFilter, now])

  // ── Actions ────────────────────────────────────────────────────────────────

  /** Append-only audit log entry. Never include e-mails/phones/content. */
  const logActivity = async (type: string, message: string, targetId?: string) => {
    if (!me) return
    try {
      await addDoc(collection(db, "activities"), {
        type, message, targetId: targetId || null,
        actorId: me.id, actorName: displayName(me),
        createdAt: serverTimestamp(),
      })
    } catch (e) {
      console.error("[Admin] audit log failed", e)
    }
  }

  const runAction = async (fn: () => Promise<void>, errorMsg: string) => {
    setBusy(true)
    try {
      await fn()
    } catch (e: any) {
      console.error(e)
      toast.error(e?.code === "permission-denied" ? "Not allowed (permission denied)" : errorMsg)
    } finally {
      setBusy(false)
    }
  }

  const askConfirm = (c: ConfirmState) => setConfirm(c)

  const setUserBanned = (u: any, banned: boolean) => {
    if (u.id === me?.id) return toast.error("You can't ban yourself.")
    if (isAdminUser(u)) return toast.error("Admins can't be banned.")
    askConfirm({
      title: banned ? `Ban ${displayName(u)}?` : `Unban ${displayName(u)}?`,
      description: banned
        ? "They will be signed out of the app immediately and can no longer send messages, start calls or create chats."
        : "They will be able to use VoidTalk again.",
      actionLabel: banned ? "Ban user" : "Unban user",
      destructive: banned,
      onConfirm: () => runAction(async () => {
        await updateDoc(doc(db, "users", u.id), { status: banned ? "banned" : "active" })
        await logActivity(banned ? "user_banned" : "user_unbanned", `${banned ? "banned" : "unbanned"} @${u.username || displayName(u)}`, u.id)
        toast.success(banned ? "User banned" : "User unbanned")
        setSelectedUser((cur: any) => (cur?.id === u.id ? { ...cur, status: banned ? "banned" : "active" } : cur))
      }, "Failed to update user"),
    })
  }

  const setReportStatus = (r: any, status: ReportStatus, note?: string) => runAction(async () => {
    await updateDoc(doc(db, "reports", r.id), {
      status, handledBy: me?.id || null, handledAt: serverTimestamp(), ...(note ? { action: note } : {}),
    })
    await logActivity("report_" + status, `marked a ${REPORT_REASONS[r.reason] || r.reason} report as ${status}`, r.id)
    toast.success(`Report ${status}`)
    setSelectedReport(null)
  }, "Failed to update report")

  const banFromReport = (r: any) => {
    const target = usersById[r.reportedEntityId]
    if (r.entityType !== "user" || !target) return toast.error("Only reported users can be banned.")
    if (isAdminUser(target) || target.id === me?.id) return toast.error("Admins can't be banned.")
    askConfirm({
      title: `Ban ${displayName(target)}?`,
      description: "The user is banned immediately and this report is marked as resolved.",
      actionLabel: "Ban user",
      destructive: true,
      onConfirm: () => runAction(async () => {
        await updateDoc(doc(db, "users", target.id), { status: "banned" })
        await updateDoc(doc(db, "reports", r.id), {
          status: "resolved", action: "banned", handledBy: me?.id || null, handledAt: serverTimestamp(),
        })
        await logActivity("user_banned", `banned @${target.username || displayName(target)} (report: ${REPORT_REASONS[r.reason] || r.reason})`, target.id)
        toast.success("User banned and report resolved")
        setSelectedReport(null)
      }, "Failed to ban user"),
    })
  }

  const markAllReviewed = () => {
    const pending = reportsByStatus.pending
    if (pending.length === 0) return toast("No pending reports")
    askConfirm({
      title: `Mark ${pending.length} report(s) as reviewed?`,
      description: "They move to the Reviewed tab. Nothing is deleted.",
      actionLabel: "Mark reviewed",
      onConfirm: () => runAction(async () => {
        for (let i = 0; i < pending.length; i += 400) {
          const batch = writeBatch(db)
          pending.slice(i, i + 400).forEach((r) => batch.update(doc(db, "reports", r.id), {
            status: "reviewed", handledBy: me?.id || null, handledAt: serverTimestamp(),
          }))
          await batch.commit()
        }
        await logActivity("reports_reviewed", `marked ${pending.length} report(s) as reviewed`)
        toast.success("Reports marked as reviewed")
      }, "Failed to update reports"),
    })
  }

  const toggleSetting = (key: string, value: boolean, label: string) => runAction(async () => {
    await setDoc(doc(db, "system", "config"), { [key]: value }, { merge: true })
    await logActivity("setting_changed", `turned ${label} ${value ? "on" : "off"}`)
    toast.success(`${label} ${value ? "enabled" : "disabled"}`)
  }, "Failed to save setting")

  const handleLogout = async () => {
    await signOut(auth)
    window.location.href = "/"
  }

  // ── Stories ────────────────────────────────────────────────────────────────

  const openNewStory = () => {
    setEditingStory(null)
    setStoryForm(emptyStoryForm)
    setShowStoryForm(true)
  }

  const openEditStory = (s: any) => {
    setEditingStory(s)
    setStoryForm({
      type: s.type || "update",
      title: s.title || "",
      content: s.content || "",
      mediaType: s.mediaType || "image",
      publishAt: toLocalInput(toDate(s.publishAt)),
      expiresAt: toLocalInput(toDate(s.expiresAt)),
      mediaFile: null,
    })
    setShowStoryForm(true)
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const pickStoryFile = (file: File | undefined | null) => {
    if (!file) return
    const isImage = ["image/png", "image/jpeg", "image/webp"].includes(file.type)
    const isVideo = file.type === "video/mp4"
    if (storyForm.mediaType === "image" && !isImage) return toast.error("Please choose a PNG, JPG or WebP image.")
    if (storyForm.mediaType === "video" && !isVideo) return toast.error("Please choose an MP4 video.")
    const maxMb = isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB
    if (file.size > maxMb * 1024 * 1024) return toast.error(`File is too large (max ${maxMb} MB).`)
    setStoryForm((f) => ({ ...f, mediaFile: file }))
  }

  const saveStory = (status: "published" | "draft") => {
    const title = storyForm.title.trim()
    const content = storyForm.content.trim()
    if (!title) return toast.error("Please enter a title.")
    if (title.length > MAX_TITLE) return toast.error(`Title is too long (max ${MAX_TITLE} characters).`)
    if (content.length > MAX_CONTENT) return toast.error(`Content is too long (max ${MAX_CONTENT} characters).`)
    const publishAt = storyForm.publishAt ? new Date(storyForm.publishAt) : null
    const expiresAt = storyForm.expiresAt ? new Date(storyForm.expiresAt) : null
    if (expiresAt && expiresAt.getTime() <= (publishAt?.getTime() || Date.now())) {
      return toast.error("The expiry time must be after the publish time.")
    }

    runAction(async () => {
      let mediaUrl: string = editingStory?.image || ""
      let mediaPath: string | null = editingStory?.mediaPath || null
      if (storyForm.mediaFile) {
        const file = storyForm.mediaFile
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80)
        const path = `stories/${Date.now()}_${safeName}`
        const snap = await uploadBytes(ref(storage, path), file, { contentType: file.type })
        const newUrl = await getDownloadURL(snap.ref)
        // Replace: remove the old file so unused media doesn't pile up
        if (editingStory?.image) await deleteObject(ref(storage, editingStory.image)).catch(() => { })
        mediaUrl = newUrl
        mediaPath = path
      }

      const data = {
        title, content,
        type: storyForm.type,
        mediaType: storyForm.mediaType,
        image: mediaUrl,
        mediaPath,
        status,
        publishAt: publishAt ? Timestamp.fromDate(publishAt) : null,
        expiresAt: expiresAt ? Timestamp.fromDate(expiresAt) : null,
        updatedAt: serverTimestamp(),
      }

      if (editingStory) {
        await updateDoc(doc(db, "stories", editingStory.id), data)
        await logActivity("story_updated", `updated story "${title}" (${status})`, editingStory.id)
        toast.success("Story updated")
      } else {
        const created = await addDoc(collection(db, "stories"), { ...data, views: 0, createdAt: serverTimestamp(), createdBy: me?.id || null })
        await logActivity("story_created", `${status === "draft" ? "saved draft" : "published story"} "${title}"`, created.id)
        toast.success(status === "draft" ? "Draft saved" : publishAt && publishAt.getTime() > Date.now() ? "Story scheduled" : "Story published")
      }
      setShowStoryForm(false)
      setEditingStory(null)
      setStoryForm(emptyStoryForm)
    }, "Failed to save story")
  }

  const deleteStory = (s: any) => askConfirm({
    title: `Delete "${s.title}"?`,
    description: "The story and its media are removed permanently.",
    actionLabel: "Delete",
    destructive: true,
    onConfirm: () => runAction(async () => {
      if (s.image) await deleteObject(ref(storage, s.image)).catch(() => { })
      await deleteDoc(doc(db, "stories", s.id))
      await logActivity("story_deleted", `deleted story "${s.title}"`, s.id)
      toast.success("Story deleted")
    }, "Failed to delete story"),
  })

  // ── Small render helpers ───────────────────────────────────────────────────

  const getStoryTypeColor = (type: string) => ({
    update: "bg-blue-500/20 text-blue-600 dark:text-blue-400 border-blue-500/30",
    feature: "bg-purple-500/20 text-purple-600 dark:text-purple-400 border-purple-500/30",
    promo: "bg-amber-500/20 text-amber-600 dark:text-amber-400 border-amber-500/30",
    tip: "bg-green-500/20 text-green-600 dark:text-green-400 border-green-500/30",
    event: "bg-pink-500/20 text-pink-600 dark:text-pink-400 border-pink-500/30",
  } as Record<string, string>)[type] || "bg-gray-500/20 text-gray-600 dark:text-gray-400 border-gray-500/30"

  const storyStateColor = (st: StoryState) => ({
    published: "bg-green-500/20 text-green-600 dark:text-green-400",
    scheduled: "bg-blue-500/20 text-blue-600 dark:text-blue-400",
    draft: "bg-gray-500/20 text-gray-600 dark:text-gray-400",
    expired: "bg-red-500/20 text-red-600 dark:text-red-400",
  })[st]

  const userStateColor = (st: UserState) => ({
    online: "bg-green-500/20 text-green-600 dark:text-green-400",
    active: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    inactive: "bg-gray-500/20 text-gray-600 dark:text-gray-400",
    banned: "bg-red-500/20 text-red-600 dark:text-red-400",
  })[st]

  const reportStatusColor = (st: string) => ({
    pending: "bg-amber-500/20 text-amber-600 dark:text-amber-400",
    reviewed: "bg-blue-500/20 text-blue-600 dark:text-blue-400",
    resolved: "bg-green-500/20 text-green-600 dark:text-green-400",
    dismissed: "bg-gray-500/20 text-gray-600 dark:text-gray-400",
  } as Record<string, string>)[st] || "bg-gray-500/20 text-gray-600 dark:text-gray-400"

  const getStoryIcon = (type: string) => {
    switch (type) {
      case "feature": return <Zap className="h-4 w-4" />
      case "promo": return <Gift className="h-4 w-4" />
      case "tip": return <Megaphone className="h-4 w-4" />
      case "event": return <Play className="h-4 w-4" />
      default: return <Sparkles className="h-4 w-4" />
    }
  }

  const Trend = ({ current, previous, suffix }: { current: number; previous: number; suffix: string }) => {
    if (current === previous) {
      return <div className="flex items-center gap-1 mt-2 text-muted-foreground text-sm"><Minus className="h-4 w-4" /><span>same as {suffix}</span></div>
    }
    const up = current > previous
    const pct = previous === 0 ? null : Math.round(((current - previous) / previous) * 100)
    return (
      <div className={cn("flex items-center gap-1 mt-2 text-sm", up ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400")}>
        {up ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
        <span>{pct === null ? `+${current}` : `${up ? "+" : ""}${pct}%`} vs {suffix}</span>
      </div>
    )
  }

  const reportedLabel = (r: any) => {
    if (r.entityType === "user") {
      const u = usersById[r.reportedEntityId]
      return u ? `${displayName(u)}${u.username ? ` (@${u.username})` : ""}` : "Deleted user"
    }
    // Admins are not group members and cannot (and should not) read group data
    return `Group ${String(r.reportedEntityId || "").slice(0, 8)}…`
  }

  const UserAvatar = ({ u, size = "h-10 w-10" }: { u: any; size?: string }) => (
    <Avatar className={size}>
      {u.photoURL ? <AvatarImage src={u.photoURL} alt={displayName(u)} className="object-cover" /> : null}
      <AvatarFallback className="bg-primary/20 text-primary">{initials(displayName(u))}</AvatarFallback>
    </Avatar>
  )

  const ReportCard = ({ r }: { r: any }) => {
    const reporter = usersById[r.reporterId]
    const status = r.status || "pending"
    return (
      <Card className="bg-card border-border">
        <CardContent className="p-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <div className={cn("h-10 w-10 rounded-full flex items-center justify-center flex-shrink-0", reportStatusColor(status))}>
                <Flag className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="font-medium text-foreground truncate">{reportedLabel(r)}</p>
                  <Badge className={reportStatusColor(status)}>{status}</Badge>
                  {(reportCountByEntity[r.reportedEntityId] || 0) > 1 && (
                    <Badge className="bg-red-500/20 text-red-600 dark:text-red-400">{reportCountByEntity[r.reportedEntityId]} reports</Badge>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">
                  {r.entityType === "group" ? "Group" : "User"} reported for {REPORT_REASONS[r.reason] || r.reason}
                  {reporter ? ` by ${displayName(reporter)}` : ""}
                </p>
                <p className="text-xs text-muted-foreground mt-1">{timeAgo(toDate(r.timestamp))}{r.action ? ` · action: ${r.action}` : ""}</p>
              </div>
            </div>
            <div className="flex items-center gap-2 sm:ml-0 ml-14 flex-wrap">
              <Button variant="outline" size="sm" className="gap-1" onClick={() => setSelectedReport(r)}>
                <Eye className="h-4 w-4" /> View
              </Button>
              {(status === "pending" || status === "reviewed") && (
                <>
                  <Button variant="outline" size="sm" className="gap-1 text-green-600 dark:text-green-400 hover:text-green-300" disabled={busy}
                    onClick={() => setReportStatus(r, "dismissed", "dismissed")}>
                    <CheckCircle className="h-4 w-4" /> Dismiss
                  </Button>
                  {r.entityType === "user" && usersById[r.reportedEntityId]?.status !== "banned" && (
                    <Button variant="destructive" size="sm" className="gap-1" disabled={busy} onClick={() => banFromReport(r)}>
                      <Ban className="h-4 w-4" /> Ban
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    )
  }

  // ── Gates ──────────────────────────────────────────────────────────────────

  if (checkingAuth) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    )
  }

  if (!isAdmin) {
    return (
      <div className="flex h-screen flex-col items-center justify-center bg-background">
        <AlertTriangle className="h-12 w-12 text-red-500 mb-4" />
        <h1 className="text-2xl font-bold text-foreground">Access Denied</h1>
        <p className="text-muted-foreground mt-2">You must be an administrator to view this page.</p>
        <Button className="mt-6" onClick={() => (window.location.href = "/")}>Return Home</Button>
      </div>
    )
  }

  const pendingCount = reportsByStatus.pending.length
  const navItems = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "stories", label: "Stories", icon: Megaphone },
    { id: "users", label: "Users", icon: Users },
    { id: "messages", label: "Messages", icon: MessageSquare },
    { id: "reports", label: "Reports", icon: Flag, badge: pendingCount || undefined },
    { id: "settings", label: "Settings", icon: Settings },
  ]

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Mobile Header */}
      <header className="lg:hidden flex items-center justify-between p-4 border-b border-border bg-card sticky top-0 z-40">
        <button onClick={() => setSidebarOpen(true)} className="p-2 rounded-lg hover:bg-secondary transition-colors">
          <Menu className="h-5 w-5 text-foreground" />
        </button>
        <h1 className="font-semibold text-foreground">VoidTalk Admin</h1>
        <button className="p-2 rounded-lg hover:bg-secondary transition-colors relative" onClick={() => setActiveSection("reports")}
          title={pendingCount ? `${pendingCount} pending report(s)` : "No pending reports"}>
          <Bell className="h-5 w-5 text-foreground" />
          {pendingCount > 0 && <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-red-500" />}
        </button>
      </header>

      <div className="flex">
        {sidebarOpen && <div className="fixed inset-0 bg-black/50 z-40 lg:hidden" onClick={() => setSidebarOpen(false)} />}

        {/* Sidebar */}
        <aside className={cn(
          "fixed lg:static inset-y-0 left-0 z-50 w-64 bg-card border-r border-border transform transition-transform duration-200 ease-in-out lg:transform-none",
          sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0",
        )}>
          <div className="flex flex-col h-full">
            <div className="flex items-center justify-between p-4 border-b border-border">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-primary flex items-center justify-center">
                  <MessageSquare className="h-5 w-5 text-primary-foreground" />
                </div>
                <div>
                  <h1 className="font-semibold text-foreground">VoidTalk</h1>
                  <p className="text-xs text-muted-foreground">Admin Panel</p>
                </div>
              </div>
              <button onClick={() => setSidebarOpen(false)} className="lg:hidden p-1 rounded hover:bg-secondary">
                <X className="h-5 w-5 text-muted-foreground" />
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => (
                <button key={item.id} onClick={() => { setActiveSection(item.id); setSidebarOpen(false) }}
                  className={cn(
                    "flex items-center gap-3 w-full px-3 py-2.5 rounded-lg transition-colors text-left",
                    activeSection === item.id ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}>
                  <item.icon className="h-5 w-5" />
                  <span className="font-medium">{item.label}</span>
                  {item.badge && <span className="ml-auto px-2 py-0.5 rounded-full bg-red-500 text-white text-xs">{item.badge}</span>}
                </button>
              ))}
            </nav>

            <div className="p-3 border-t border-border space-y-2">
              <div className="flex items-center gap-3 px-3 py-2">
                <UserAvatar u={me || {}} size="h-8 w-8" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{displayName(me)}</p>
                  <p className="text-xs text-muted-foreground flex items-center gap-1"><Shield className="h-3 w-3" /> Administrator</p>
                </div>
              </div>
              <div className="flex items-center justify-between px-3 py-2">
                <div className="flex items-center gap-2">
                  {darkMode ? <Moon className="h-4 w-4 text-muted-foreground" /> : <Sun className="h-4 w-4 text-muted-foreground" />}
                  <span className="text-sm text-muted-foreground">Dark Mode</span>
                </div>
                <Switch checked={darkMode} onCheckedChange={setDarkMode} />
              </div>
              <button onClick={handleLogout} className="flex items-center gap-3 w-full px-3 py-2.5 rounded-lg text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors">
                <LogOut className="h-5 w-5" />
                <span className="font-medium">Logout</span>
              </button>
            </div>
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 min-h-screen overflow-x-hidden">
          <div className="p-4 lg:p-6 max-w-7xl mx-auto">

            {/* ── Dashboard ─────────────────────────────────────────────── */}
            {activeSection === "dashboard" && (
              <div className="space-y-6">
                <div>
                  <h1 className="text-2xl font-bold text-foreground">Dashboard</h1>
                  <p className="text-muted-foreground">Welcome back, {displayName(me)}</p>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <Card className="bg-card border-border">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">Total Users</p>
                          <p className="text-2xl font-bold text-foreground">{formatCount(users.length)}</p>
                        </div>
                        <div className="h-10 w-10 rounded-full bg-blue-500/20 flex items-center justify-center"><Users className="h-5 w-5 text-blue-600 dark:text-blue-400" /></div>
                      </div>
                      <div className="flex items-center gap-1 mt-2 text-sm text-muted-foreground">
                        <UserPlus className="h-4 w-4 text-green-600 dark:text-green-400" />
                        <span>{userCounts.new7d} new in 7 days</span>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="bg-card border-border">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">Online Now</p>
                          <p className="text-2xl font-bold text-foreground">{formatCount(userCounts.online)}</p>
                        </div>
                        <div className="h-10 w-10 rounded-full bg-green-500/20 flex items-center justify-center"><Activity className="h-5 w-5 text-green-600 dark:text-green-400" /></div>
                      </div>
                      <div className="flex items-center gap-1 mt-2 text-sm text-muted-foreground">
                        <Clock className="h-4 w-4" />
                        <span>{userCounts.activeToday} active in 24 h</span>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="bg-card border-border">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">Messages Today</p>
                          <p className="text-2xl font-bold text-foreground">{formatCount(messagesToday)}</p>
                        </div>
                        <div className="h-10 w-10 rounded-full bg-purple-500/20 flex items-center justify-center"><MessageSquare className="h-5 w-5 text-purple-600 dark:text-purple-400" /></div>
                      </div>
                      <Trend current={messagesToday} previous={messagesYesterday} suffix="yesterday" />
                    </CardContent>
                  </Card>

                  <Card className="bg-card border-border">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">Story Views</p>
                          <p className="text-2xl font-bold text-foreground">{formatCount(totalStoryViews)}</p>
                        </div>
                        <div className="h-10 w-10 rounded-full bg-amber-500/20 flex items-center justify-center"><Eye className="h-5 w-5 text-amber-600 dark:text-amber-400" /></div>
                      </div>
                      <div className="flex items-center gap-1 mt-2 text-sm text-muted-foreground">
                        <Megaphone className="h-4 w-4" />
                        <span>{liveStories} live {liveStories === 1 ? "story" : "stories"}</span>
                      </div>
                    </CardContent>
                  </Card>
                </div>

                <div className="grid lg:grid-cols-2 gap-4">
                  <Card className="bg-card border-border">
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-lg flex items-center gap-2"><Activity className="h-5 w-5 text-primary" /> Live Activity</CardTitle>
                        <div className="flex items-center gap-1.5">
                          <span className="relative flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500"></span>
                          </span>
                          <span className="text-xs text-green-600 dark:text-green-400">Live</span>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-1 max-h-[300px] overflow-y-auto">
                      {activityFeed.length === 0 ? (
                        <p className="text-center text-muted-foreground p-4">No recent activity.</p>
                      ) : activityFeed.map((a) => (
                        <div key={a.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-secondary/30 transition-colors">
                          <div className={cn("h-8 w-8 rounded-full bg-secondary flex items-center justify-center flex-shrink-0",
                            a.icon === "ban" ? "text-red-600 dark:text-red-400" : a.icon === "signup" ? "text-green-600 dark:text-green-400" : a.icon === "report" ? "text-amber-600 dark:text-amber-400" : "text-blue-600 dark:text-blue-400")}>
                            {a.icon === "ban" ? <Ban className="h-4 w-4" /> : a.icon === "signup" ? <UserPlus className="h-4 w-4" /> : a.icon === "report" ? <Flag className="h-4 w-4" /> : <Shield className="h-4 w-4" />}
                          </div>
                          <p className="text-sm text-foreground truncate flex-1 min-w-0">{a.text}</p>
                          <span className="text-xs text-muted-foreground flex-shrink-0">{timeAgo(a.at)}</span>
                        </div>
                      ))}
                    </CardContent>
                  </Card>

                  <Card className="bg-card border-border">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-lg flex items-center gap-2"><AlertTriangle className="h-5 w-5 text-amber-500" /> Pending Reports</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3 max-h-[300px] overflow-y-auto">
                      {reportsByStatus.pending.slice(0, 5).map((r) => (
                        <div key={r.id} className="flex items-start gap-3 p-3 rounded-lg border border-border hover:bg-secondary/30 transition-colors">
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium text-foreground truncate">{REPORT_REASONS[r.reason] || r.reason}</p>
                            <p className="text-xs text-muted-foreground truncate">{reportedLabel(r)} · {timeAgo(toDate(r.timestamp))}</p>
                          </div>
                          <Button variant="ghost" size="sm" className="h-8 p-2 text-xs" onClick={() => setSelectedReport(r)}>View</Button>
                        </div>
                      ))}
                      {pendingCount === 0 && <p className="text-center text-muted-foreground text-sm p-4">No pending reports.</p>}
                    </CardContent>
                  </Card>
                </div>
              </div>
            )}

            {/* ── Stories ───────────────────────────────────────────────── */}
            {activeSection === "stories" && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h1 className="text-2xl font-bold text-foreground">Stories</h1>
                    <p className="text-muted-foreground">Manage announcements and updates shown to all users</p>
                  </div>
                  <Button className="gap-2" onClick={openNewStory}><Plus className="h-4 w-4" /> Create Story</Button>
                </div>

                {showStoryForm && (
                  <Card className="bg-card border-border">
                    <CardHeader>
                      <div className="flex items-center justify-between">
                        <CardTitle>{editingStory ? "Edit Story" : "Create New Story"}</CardTitle>
                        <Button variant="ghost" size="sm" onClick={() => { setShowStoryForm(false); setEditingStory(null) }}><X className="h-4 w-4" /></Button>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="grid sm:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label>Story Type</Label>
                          <Select value={storyForm.type} onValueChange={(v) => setStoryForm({ ...storyForm, type: v })}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="update">Update</SelectItem>
                              <SelectItem value="feature">Feature</SelectItem>
                              <SelectItem value="promo">Promotion</SelectItem>
                              <SelectItem value="tip">Tip</SelectItem>
                              <SelectItem value="event">Event</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-2">
                          <Label>Media Type</Label>
                          <Select value={storyForm.mediaType} onValueChange={(v) => setStoryForm({ ...storyForm, mediaType: v, mediaFile: null })}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="image">Image</SelectItem>
                              <SelectItem value="video">Video</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <Label>Title <span className="text-xs text-muted-foreground">({storyForm.title.length}/{MAX_TITLE})</span></Label>
                        <Input placeholder="Enter story title..." maxLength={MAX_TITLE} value={storyForm.title}
                          onChange={(e) => setStoryForm({ ...storyForm, title: e.target.value })} />
                      </div>
                      <div className="space-y-2">
                        <Label>Content <span className="text-xs text-muted-foreground">({storyForm.content.length}/{MAX_CONTENT})</span></Label>
                        <Textarea placeholder="Enter story content..." rows={4} maxLength={MAX_CONTENT} value={storyForm.content}
                          onChange={(e) => setStoryForm({ ...storyForm, content: e.target.value })} />
                      </div>
                      <div className="space-y-2">
                        <Label>Media {editingStory?.image && !storyForm.mediaFile && <span className="text-xs text-muted-foreground">(current media is kept unless you choose a new file)</span>}</Label>
                        <input type="file" className="hidden" ref={fileInputRef}
                          onChange={(e) => { pickStoryFile(e.target.files?.[0]); e.target.value = "" }}
                          accept={storyForm.mediaType === "image" ? "image/png,image/jpeg,image/webp" : "video/mp4"} />
                        <div
                          className={cn("border-2 border-dashed rounded-lg p-8 text-center transition-colors cursor-pointer",
                            isDragging ? "border-primary bg-primary/10" : "border-border hover:border-primary/50")}
                          onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
                          onDragLeave={(e) => { e.preventDefault(); setIsDragging(false) }}
                          onDrop={(e) => { e.preventDefault(); setIsDragging(false); pickStoryFile(e.dataTransfer.files?.[0]) }}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <div className="flex flex-col items-center gap-2">
                            {storyForm.mediaFile ? (
                              <>
                                <CheckCircle className="h-8 w-8 text-green-500 mb-2" />
                                <p className="text-sm font-medium text-foreground">{storyForm.mediaFile.name}</p>
                                <p className="text-xs text-muted-foreground">{(storyForm.mediaFile.size / 1024 / 1024).toFixed(1)} MB · ready to upload</p>
                              </>
                            ) : (
                              <>
                                {storyForm.mediaType === "image" ? <Image className="h-8 w-8 text-muted-foreground" /> : <Video className="h-8 w-8 text-muted-foreground" />}
                                <p className="text-sm text-muted-foreground">Click to upload or drag and drop (optional)</p>
                                <p className="text-xs text-muted-foreground">
                                  {storyForm.mediaType === "image" ? `PNG, JPG or WebP up to ${MAX_IMAGE_MB} MB` : `MP4 up to ${MAX_VIDEO_MB} MB`}
                                </p>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="grid sm:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label>Publish at (optional — leave empty to publish now)</Label>
                          <Input type="datetime-local" value={storyForm.publishAt} onChange={(e) => setStoryForm({ ...storyForm, publishAt: e.target.value })} />
                        </div>
                        <div className="space-y-2">
                          <Label>Expires at (optional)</Label>
                          <Input type="datetime-local" value={storyForm.expiresAt} onChange={(e) => setStoryForm({ ...storyForm, expiresAt: e.target.value })} />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2 pt-4 flex-wrap">
                        <Button variant="outline" onClick={() => { setShowStoryForm(false); setEditingStory(null) }}>Cancel</Button>
                        <Button variant="outline" className="gap-2" disabled={busy} onClick={() => saveStory("draft")}>
                          <FileText className="h-4 w-4" /> Save Draft
                        </Button>
                        <Button className="gap-2" disabled={busy} onClick={() => saveStory("published")}>
                          <Send className="h-4 w-4" />
                          {busy ? "Saving…" : storyForm.publishAt && new Date(storyForm.publishAt).getTime() > Date.now() ? "Schedule" : "Publish Now"}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                )}

                <div className="flex flex-wrap gap-2">
                  {(["all", "published", "scheduled", "draft", "expired"] as const).map((f) => {
                    const count = f === "all" ? storiesData.length : storiesData.filter((s) => storyState(s, now) === f).length
                    return (
                      <Badge key={f} variant={storyFilter === f ? "secondary" : "outline"} className="cursor-pointer hover:bg-secondary capitalize"
                        onClick={() => setStoryFilter(f)}>
                        {f === "draft" ? "Drafts" : f} ({count})
                      </Badge>
                    )
                  })}
                </div>

                <Card className="bg-card border-border overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border bg-secondary/30">
                          <th className="text-left p-4 text-sm font-medium text-muted-foreground">Story</th>
                          <th className="text-left p-4 text-sm font-medium text-muted-foreground hidden sm:table-cell">Type</th>
                          <th className="text-left p-4 text-sm font-medium text-muted-foreground hidden md:table-cell">Status</th>
                          <th className="text-left p-4 text-sm font-medium text-muted-foreground hidden lg:table-cell">Views</th>
                          <th className="text-left p-4 text-sm font-medium text-muted-foreground hidden lg:table-cell">Schedule</th>
                          <th className="text-right p-4 text-sm font-medium text-muted-foreground">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredStories.map((story) => {
                          const st = storyState(story, now)
                          return (
                            <tr key={story.id} className="border-b border-border hover:bg-secondary/20">
                              <td className="p-4">
                                <div className="flex items-center gap-3">
                                  <div className="h-12 w-12 rounded-lg overflow-hidden bg-secondary flex-shrink-0 flex items-center justify-center text-muted-foreground">
                                    {story.image ? (
                                      story.mediaType === "video"
                                        ? <video src={story.image} className="h-full w-full object-cover" muted preload="metadata" />
                                        : <img src={story.image} alt={story.title} className="h-full w-full object-cover" />
                                    ) : getStoryIcon(story.type)}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="font-medium text-foreground truncate max-w-[220px]">{story.title}</p>
                                    <p className="text-sm text-muted-foreground truncate max-w-[220px]">{story.content}</p>
                                  </div>
                                </div>
                              </td>
                              <td className="p-4 hidden sm:table-cell">
                                <Badge className={cn("border", getStoryTypeColor(story.type))}>
                                  {getStoryIcon(story.type)}<span className="ml-1 capitalize">{story.type}</span>
                                </Badge>
                              </td>
                              <td className="p-4 hidden md:table-cell">
                                <Badge className={storyStateColor(st)}>
                                  {st === "published" && <CheckCircle className="h-3 w-3 mr-1" />}
                                  {st === "scheduled" && <Clock className="h-3 w-3 mr-1" />}
                                  {st === "draft" && <FileText className="h-3 w-3 mr-1" />}
                                  <span className="capitalize">{st}</span>
                                </Badge>
                              </td>
                              <td className="p-4 hidden lg:table-cell">
                                <div className="flex items-center gap-1 text-foreground"><Eye className="h-4 w-4 text-muted-foreground" />{(Number(story.views) || 0).toLocaleString()}</div>
                              </td>
                              <td className="p-4 hidden lg:table-cell text-xs text-muted-foreground">
                                {toDate(story.publishAt) ? <div>From {toDate(story.publishAt)!.toLocaleString()}</div> : null}
                                {toDate(story.expiresAt) ? <div>Until {toDate(story.expiresAt)!.toLocaleString()}</div> : null}
                                {!story.publishAt && !story.expiresAt && "—"}
                              </td>
                              <td className="p-4">
                                <div className="flex items-center justify-end gap-1">
                                  <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title="Edit" onClick={() => openEditStory(story)}><Edit className="h-4 w-4" /></Button>
                                  <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-red-600 dark:text-red-400 hover:text-red-300" title="Delete" onClick={() => deleteStory(story)}><Trash2 className="h-4 w-4" /></Button>
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                        {filteredStories.length === 0 && (
                          <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No stories here yet.</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </div>
            )}

            {/* ── Users ─────────────────────────────────────────────────── */}
            {activeSection === "users" && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h1 className="text-2xl font-bold text-foreground">Users</h1>
                    <p className="text-muted-foreground">Manage user accounts</p>
                  </div>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input placeholder="Search name, username, e-mail, phone…" className="pl-10 w-72" value={userSearch} onChange={(e) => setUserSearch(e.target.value)} />
                  </div>
                </div>

                <div className="grid sm:grid-cols-3 gap-4">
                  <Card className="bg-card border-border"><CardContent className="p-4 flex items-center gap-4">
                    <div className="h-12 w-12 rounded-full bg-blue-500/20 flex items-center justify-center"><Users className="h-6 w-6 text-blue-600 dark:text-blue-400" /></div>
                    <div><p className="text-2xl font-bold text-foreground">{formatCount(users.length)}</p><p className="text-sm text-muted-foreground">Total users</p></div>
                  </CardContent></Card>
                  <Card className="bg-card border-border"><CardContent className="p-4 flex items-center gap-4">
                    <div className="h-12 w-12 rounded-full bg-green-500/20 flex items-center justify-center"><CheckCircle className="h-6 w-6 text-green-600 dark:text-green-400" /></div>
                    <div><p className="text-2xl font-bold text-foreground">{formatCount(userCounts.activeToday)}</p><p className="text-sm text-muted-foreground">Active in last 24 h</p></div>
                  </CardContent></Card>
                  <Card className="bg-card border-border"><CardContent className="p-4 flex items-center gap-4">
                    <div className="h-12 w-12 rounded-full bg-red-500/20 flex items-center justify-center"><Ban className="h-6 w-6 text-red-600 dark:text-red-400" /></div>
                    <div><p className="text-2xl font-bold text-foreground">{formatCount(userCounts.banned)}</p><p className="text-sm text-muted-foreground">Banned users</p></div>
                  </CardContent></Card>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Select value={userFilter} onValueChange={(v) => setUserFilter(v as any)}>
                    <SelectTrigger className="w-[150px] bg-secondary border-border"><SelectValue placeholder="Status" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All users</SelectItem>
                      <SelectItem value="online">Online now</SelectItem>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="inactive">Inactive (30 d+)</SelectItem>
                      <SelectItem value="banned">Banned</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={userSort} onValueChange={setUserSort}>
                    <SelectTrigger className="w-[160px] bg-secondary border-border"><SelectValue placeholder="Sort by" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="newest">Newest first</SelectItem>
                      <SelectItem value="oldest">Oldest first</SelectItem>
                      <SelectItem value="name">Name A–Z</SelectItem>
                      <SelectItem value="lastActive">Recently active</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <Card className="bg-card border-border">
                  <CardContent className="p-0">
                    {/* Desktop table */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full">
                        <thead>
                          <tr className="border-b border-border">
                            <th className="text-left p-4 text-sm font-medium text-muted-foreground">User</th>
                            <th className="text-left p-4 text-sm font-medium text-muted-foreground">Contact</th>
                            <th className="text-left p-4 text-sm font-medium text-muted-foreground">Status</th>
                            <th className="text-left p-4 text-sm font-medium text-muted-foreground">Last active</th>
                            <th className="text-left p-4 text-sm font-medium text-muted-foreground">Joined</th>
                            <th className="text-left p-4 text-sm font-medium text-muted-foreground">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pagedUsers.map((u) => {
                            const st = userState(u, now)
                            return (
                              <tr key={u.id} className="border-b border-border hover:bg-secondary/30 transition-colors">
                                <td className="p-4">
                                  <div className="flex items-center gap-3">
                                    <UserAvatar u={u} />
                                    <div className="min-w-0">
                                      <p className="font-medium text-foreground flex items-center gap-1.5">
                                        {displayName(u)} {isAdminUser(u) && <Shield className="h-3.5 w-3.5 text-primary" />}
                                      </p>
                                      {u.username && <p className="text-sm text-muted-foreground">@{u.username}</p>}
                                    </div>
                                  </div>
                                </td>
                                <td className="p-4 text-sm text-muted-foreground">{maskEmail(u.email) || maskPhone(u.phone) || "—"}</td>
                                <td className="p-4"><Badge className={cn("capitalize", userStateColor(st))}>{st}</Badge></td>
                                <td className="p-4 text-sm text-muted-foreground">{timeAgo(toDate(u.lastSeen))}</td>
                                <td className="p-4 text-sm text-muted-foreground">{formatDate(toDate(u.createdAt))}</td>
                                <td className="p-4">
                                  <div className="flex items-center gap-1">
                                    <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title="View details" onClick={() => setSelectedUser(u)}>
                                      <Eye className="h-4 w-4 text-muted-foreground" />
                                    </Button>
                                    {!isAdminUser(u) && u.id !== me?.id && (
                                      u.status === "banned" ? (
                                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title="Unban" onClick={() => setUserBanned(u, false)}>
                                          <CheckCircle className="h-4 w-4 text-green-600 dark:text-green-400" />
                                        </Button>
                                      ) : (
                                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title="Ban" onClick={() => setUserBanned(u, true)}>
                                          <Ban className="h-4 w-4 text-red-600 dark:text-red-400" />
                                        </Button>
                                      )
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile cards */}
                    <div className="md:hidden divide-y divide-border">
                      {pagedUsers.map((u) => {
                        const st = userState(u, now)
                        return (
                          <div key={u.id} className="p-4">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <UserAvatar u={u} size="h-12 w-12" />
                                <div className="min-w-0">
                                  <p className="font-medium text-foreground truncate flex items-center gap-1.5">
                                    {displayName(u)} {isAdminUser(u) && <Shield className="h-3.5 w-3.5 text-primary" />}
                                  </p>
                                  {u.username && <p className="text-sm text-muted-foreground">@{u.username}</p>}
                                  <p className="text-xs text-muted-foreground mt-0.5">{maskEmail(u.email) || maskPhone(u.phone)}</p>
                                </div>
                              </div>
                              <Badge className={cn("capitalize flex-shrink-0", userStateColor(st))}>{st}</Badge>
                            </div>
                            <div className="flex items-center justify-between mt-3 pt-3 border-t border-border">
                              <div className="flex items-center gap-4 text-sm text-muted-foreground">
                                <span>Seen {timeAgo(toDate(u.lastSeen))}</span>
                                <span>Joined {formatDate(toDate(u.createdAt))}</span>
                              </div>
                              <div className="flex items-center gap-1">
                                <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setSelectedUser(u)}><Eye className="h-4 w-4 text-muted-foreground" /></Button>
                                {!isAdminUser(u) && u.id !== me?.id && (
                                  u.status === "banned"
                                    ? <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setUserBanned(u, false)}><CheckCircle className="h-4 w-4 text-green-600 dark:text-green-400" /></Button>
                                    : <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setUserBanned(u, true)}><Ban className="h-4 w-4 text-red-600 dark:text-red-400" /></Button>
                                )}
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {pagedUsers.length === 0 && <p className="p-8 text-center text-muted-foreground">No users match.</p>}

                    <div className="flex items-center justify-between p-4 border-t border-border">
                      <p className="text-sm text-muted-foreground">
                        {filteredUsers.length === 0 ? "0 users" :
                          `Showing ${currentPage * PAGE_SIZE + 1}–${Math.min((currentPage + 1) * PAGE_SIZE, filteredUsers.length)} of ${filteredUsers.length.toLocaleString()} users`}
                      </p>
                      <div className="flex items-center gap-2">
                        <Button variant="outline" size="sm" disabled={currentPage === 0} onClick={() => setUserPage(currentPage - 1)}>Previous</Button>
                        <Button variant="outline" size="sm" disabled={currentPage >= pageCount - 1} onClick={() => setUserPage(currentPage + 1)}>Next</Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}

            {/* ── Reports ───────────────────────────────────────────────── */}
            {activeSection === "reports" && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h1 className="text-2xl font-bold text-foreground">Reports</h1>
                    <p className="text-muted-foreground">Review and moderate reports from users</p>
                  </div>
                  <Button variant="outline" size="sm" disabled={busy || pendingCount === 0} onClick={markAllReviewed}>Mark all as reviewed</Button>
                </div>

                <Tabs defaultValue="pending" className="w-full">
                  <TabsList className="bg-secondary">
                    <TabsTrigger value="pending">Pending ({reportsByStatus.pending.length})</TabsTrigger>
                    <TabsTrigger value="reviewed">Reviewed ({reportsByStatus.reviewed.length})</TabsTrigger>
                    <TabsTrigger value="resolved">Resolved ({reportsByStatus.resolved.length})</TabsTrigger>
                  </TabsList>
                  {(["pending", "reviewed", "resolved"] as const).map((tab) => (
                    <TabsContent key={tab} value={tab} className="mt-4 space-y-3">
                      {reportsByStatus[tab].map((r) => <ReportCard key={r.id} r={r} />)}
                      {reportsByStatus[tab].length === 0 && (
                        <Card className="bg-card border-border"><CardContent className="p-6"><p className="text-muted-foreground text-center">No {tab} reports</p></CardContent></Card>
                      )}
                    </TabsContent>
                  ))}
                </Tabs>
              </div>
            )}

            {/* ── Messages (anonymous statistics only) ──────────────────── */}
            {activeSection === "messages" && (
              <div className="space-y-6">
                <div>
                  <h1 className="text-2xl font-bold text-foreground">Messages</h1>
                  <p className="text-muted-foreground">Messaging activity</p>
                </div>

                <Card className="bg-card border-border">
                  <CardContent className="p-4 flex items-start gap-3">
                    <Lock className="h-5 w-5 text-primary mt-0.5 flex-shrink-0" />
                    <p className="text-sm text-muted-foreground">
                      Messages are end-to-end encrypted. Admins can't read them — this page only shows anonymous daily totals
                      counted by the server (no senders, no recipients, no content). Days are in UTC.
                    </p>
                  </CardContent>
                </Card>

                <div className="grid sm:grid-cols-3 gap-4">
                  <Card className="bg-card border-border"><CardContent className="p-4 flex items-center gap-4">
                    <div className="h-12 w-12 rounded-full bg-purple-500/20 flex items-center justify-center"><MessageSquare className="h-6 w-6 text-purple-600 dark:text-purple-400" /></div>
                    <div><p className="text-2xl font-bold text-foreground">{formatCount(totals7d.messages)}</p><p className="text-sm text-muted-foreground">Messages, last 7 days</p></div>
                  </CardContent></Card>
                  <Card className="bg-card border-border"><CardContent className="p-4 flex items-center gap-4">
                    <div className="h-12 w-12 rounded-full bg-blue-500/20 flex items-center justify-center"><Mic className="h-6 w-6 text-blue-600 dark:text-blue-400" /></div>
                    <div><p className="text-2xl font-bold text-foreground">{formatCount(totals7d.voice)}</p><p className="text-sm text-muted-foreground">Voice messages, 7 days</p></div>
                  </CardContent></Card>
                  <Card className="bg-card border-border"><CardContent className="p-4 flex items-center gap-4">
                    <div className="h-12 w-12 rounded-full bg-green-500/20 flex items-center justify-center"><Phone className="h-6 w-6 text-green-600 dark:text-green-400" /></div>
                    <div><p className="text-2xl font-bold text-foreground">{formatCount(totals7d.calls)}</p><p className="text-sm text-muted-foreground">Calls, last 7 days</p></div>
                  </CardContent></Card>
                </div>

                <Card className="bg-card border-border overflow-hidden">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-lg">Last 14 days</CardTitle>
                    <CardDescription>Counting started when the C++ backend was deployed; earlier days show 0.</CardDescription>
                  </CardHeader>
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border bg-secondary/30">
                          <th className="text-left p-3 text-sm font-medium text-muted-foreground">Day (UTC)</th>
                          <th className="text-right p-3 text-sm font-medium text-muted-foreground">Messages</th>
                          <th className="text-right p-3 text-sm font-medium text-muted-foreground">Voice</th>
                          <th className="text-right p-3 text-sm font-medium text-muted-foreground">Calls</th>
                        </tr>
                      </thead>
                      <tbody>
                        {last14Days.map((d) => (
                          <tr key={d.date} className="border-b border-border">
                            <td className="p-3 text-sm text-foreground">{d.date}{d.date === todayKey && <span className="ml-2 text-xs text-primary">today</span>}</td>
                            <td className="p-3 text-sm text-right text-foreground tabular-nums">{d.messages.toLocaleString()}</td>
                            <td className="p-3 text-sm text-right text-foreground tabular-nums">{d.voiceMessages.toLocaleString()}</td>
                            <td className="p-3 text-sm text-right text-foreground tabular-nums">{d.calls.toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              </div>
            )}

            {/* ── Settings ──────────────────────────────────────────────── */}
            {activeSection === "settings" && (
              <div className="space-y-6">
                <div>
                  <h1 className="text-2xl font-bold text-foreground">Settings</h1>
                  <p className="text-muted-foreground">Configure application settings. Every change is recorded in the activity log.</p>
                </div>
                <Card className="bg-card border-border">
                  <CardContent className="p-6 space-y-6">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <p className="font-medium text-foreground">Push Notifications</p>
                        <p className="text-sm text-muted-foreground">Send incoming-call push notifications (handled by the backend)</p>
                      </div>
                      <Switch disabled={busy} checked={sysSettings.pushNotifications !== false}
                        onCheckedChange={(v) => toggleSetting("pushNotifications", v, "push notifications")} />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <p className="font-medium text-foreground">Maintenance Mode</p>
                        <p className="text-sm text-muted-foreground">Show a maintenance screen to everyone except the admin panel</p>
                      </div>
                      <Switch disabled={busy} checked={sysSettings.maintenanceMode === true}
                        onCheckedChange={(v) => askConfirm({
                          title: v ? "Turn on maintenance mode?" : "Turn off maintenance mode?",
                          description: v ? "All users will see a maintenance screen until you turn it off." : "Users can use the app again.",
                          actionLabel: v ? "Turn on" : "Turn off",
                          destructive: v,
                          onConfirm: () => toggleSetting("maintenanceMode", v, "maintenance mode"),
                        })} />
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <p className="font-medium text-foreground">New User Registration</p>
                        <p className="text-sm text-muted-foreground">Allow new accounts (also enforced by the database rules)</p>
                      </div>
                      <Switch disabled={busy} checked={sysSettings.registrationOpen !== false}
                        onCheckedChange={(v) => toggleSetting("registrationOpen", v, "registration")} />
                    </div>
                  </CardContent>
                </Card>

                <Card className="bg-card border-border">
                  <CardHeader className="pb-2"><CardTitle className="text-lg">Admin activity log</CardTitle>
                    <CardDescription>Append-only: entries can't be edited or deleted, not even by admins.</CardDescription></CardHeader>
                  <CardContent className="space-y-1 max-h-[320px] overflow-y-auto">
                    {activities.length === 0 && <p className="text-sm text-muted-foreground p-2">No admin actions yet.</p>}
                    {activities.map((a) => (
                      <div key={a.id} className="flex items-center justify-between gap-3 p-2 rounded-lg hover:bg-secondary/30">
                        <p className="text-sm text-foreground truncate"><span className="font-medium">{a.actorName || "Admin"}</span> {a.message}</p>
                        <span className="text-xs text-muted-foreground flex-shrink-0">{toDate(a.createdAt)?.toLocaleString() || "…"}</span>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </div>
            )}
          </div>
        </main>
      </div>

      {/* ── User details ─────────────────────────────────────────────────── */}
      <Dialog open={!!selectedUser} onOpenChange={(o) => !o && setSelectedUser(null)}>
        <DialogContent className="sm:max-w-md">
          {selectedUser && (() => {
            const u = usersById[selectedUser.id] || selectedUser
            const st = userState(u, now)
            const userReports = reports.filter((r) => r.reportedEntityId === u.id)
            return (
              <>
                <DialogHeader>
                  <div className="flex items-center gap-3">
                    <UserAvatar u={u} size="h-14 w-14" />
                    <div className="min-w-0 text-left">
                      <DialogTitle className="flex items-center gap-1.5">{displayName(u)} {isAdminUser(u) && <Shield className="h-4 w-4 text-primary" />}</DialogTitle>
                      <DialogDescription>{u.username ? `@${u.username}` : "No username"}</DialogDescription>
                    </div>
                  </div>
                </DialogHeader>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Status</span><Badge className={cn("capitalize", userStateColor(st))}>{st}</Badge></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">E-mail</span><span className="text-foreground truncate">{u.email || "—"}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Phone</span><span className="text-foreground">{u.phone || "—"}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Joined</span><span className="text-foreground">{formatDate(toDate(u.createdAt))}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Last active</span><span className="text-foreground">{timeAgo(toDate(u.lastSeen))}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Reports against</span><span className="text-foreground">{userReports.length}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Encryption key</span><span className="text-foreground">{u.publicKey ? "set up" : "not set up"}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">User ID</span><span className="text-foreground font-mono text-xs truncate">{u.id}</span></div>
                </div>
                <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Lock className="h-3 w-3" /> Messages and chats are end-to-end encrypted and not visible to admins.</p>
                {!isAdminUser(u) && u.id !== me?.id && (
                  <div className="flex justify-end">
                    {u.status === "banned"
                      ? <Button variant="outline" className="gap-2" onClick={() => setUserBanned(u, false)}><CheckCircle className="h-4 w-4" /> Unban</Button>
                      : <Button variant="destructive" className="gap-2" onClick={() => setUserBanned(u, true)}><Ban className="h-4 w-4" /> Ban user</Button>}
                  </div>
                )}
              </>
            )
          })()}
        </DialogContent>
      </Dialog>

      {/* ── Report details ───────────────────────────────────────────────── */}
      <Dialog open={!!selectedReport} onOpenChange={(o) => !o && setSelectedReport(null)}>
        <DialogContent className="sm:max-w-md">
          {selectedReport && (() => {
            const r = reports.find((x) => x.id === selectedReport.id) || selectedReport
            const reporter = usersById[r.reporterId]
            const target = r.entityType === "user" ? usersById[r.reportedEntityId] : null
            const status = r.status || "pending"
            return (
              <>
                <DialogHeader>
                  <DialogTitle>Report: {REPORT_REASONS[r.reason] || r.reason}</DialogTitle>
                  <DialogDescription>{toDate(r.timestamp)?.toLocaleString() || ""}</DialogDescription>
                </DialogHeader>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Status</span><Badge className={reportStatusColor(status)}>{status}</Badge></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Reported</span><span className="text-foreground text-right">{reportedLabel(r)}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Reported by</span><span className="text-foreground text-right">{reporter ? displayName(reporter) : "Deleted user"}</span></div>
                  <div className="flex justify-between gap-4"><span className="text-muted-foreground">Total reports against it</span><span className="text-foreground">{reportCountByEntity[r.reportedEntityId] || 1}</span></div>
                  {target && <div className="flex justify-between gap-4"><span className="text-muted-foreground">Account status</span><Badge className={cn("capitalize", userStateColor(userState(target, now)))}>{userState(target, now)}</Badge></div>}
                  {r.action && <div className="flex justify-between gap-4"><span className="text-muted-foreground">Action taken</span><span className="text-foreground">{r.action}</span></div>}
                </div>
                <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Lock className="h-3 w-3" /> Reports don't include message content (end-to-end encrypted).</p>
                <div className="flex justify-end gap-2 flex-wrap">
                  {target && <Button variant="outline" onClick={() => { setSelectedReport(null); setSelectedUser(target) }}>View user</Button>}
                  {status === "pending" && <Button variant="outline" disabled={busy} onClick={() => setReportStatus(r, "reviewed")}>Mark reviewed</Button>}
                  {(status === "pending" || status === "reviewed") && (
                    <>
                      <Button variant="outline" disabled={busy} onClick={() => setReportStatus(r, "dismissed", "dismissed")}>Dismiss</Button>
                      {target && target.status !== "banned" && !isAdminUser(target) && (
                        <Button variant="destructive" disabled={busy} onClick={() => banFromReport(r)}>Ban user</Button>
                      )}
                      {(!target || target.status === "banned") && (
                        <Button disabled={busy} onClick={() => setReportStatus(r, "resolved", "resolved")}>Resolve</Button>
                      )}
                    </>
                  )}
                </div>
              </>
            )
          })()}
        </DialogContent>
      </Dialog>

      {/* ── Confirmation ─────────────────────────────────────────────────── */}
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirm?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={confirm?.destructive ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}
              onClick={() => { const c = confirm; setConfirm(null); c?.onConfirm() }}
            >
              {confirm?.actionLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
