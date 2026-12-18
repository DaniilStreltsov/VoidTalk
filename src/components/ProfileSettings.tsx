import React, { useState, useRef, useEffect } from "react"
import { useAuth } from "../contexts/AuthContext"
import { storage, db, auth } from "../firebase"
import { ref, uploadBytesResumable, getDownloadURL } from "firebase/storage"
import { doc, updateDoc, onSnapshot, getDoc, setDoc, deleteField } from "firebase/firestore"
import { updateProfile } from "firebase/auth"
import {
    AtSign, Camera, Check, Globe, Info, KeyRound, Loader2, LogOut, Mail, Moon, Pencil, Star, ShieldCheck,
} from "lucide-react"
import { useE2E } from "../contexts/CryptoContext"
import { ChangePassphraseForm } from "./EncryptionGate"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import toast from "react-hot-toast"
import { useTheme } from "../contexts/ThemeProvider"
import { useLanguage } from "../contexts/LanguageContext"
import { UserAvatar } from "./UserAvatar"
import { PanelTopBar, Section, Row, ToggleRow } from "./panel-ui"

const BIO_MAX = 70

interface ProfileSettingsProps {
    onClose?: () => void
    onGoToStarredMessage?: (chatId: string, messageId: string) => void
}

type View = "main" | "edit" | "starred"

/** Settings, shown in the left column like Telegram (main → edit profile / starred). */
export default function ProfileSettings({ onClose, onGoToStarredMessage }: ProfileSettingsProps) {
    const { currentUser, refreshUser, logout } = useAuth() as any
    const e2e = useE2E()
    const { theme, setTheme } = useTheme()
    const { lang, setLang, t } = useLanguage()
    const ru = lang === "RU"
    const [view, setView] = useState<View>("main")
    const [showPassphrase, setShowPassphrase] = useState(false)
    const [starredMessages, setStarredMessages] = useState<any[]>([])
    const [bio, setBio] = useState<string>("")
    const [uploading, setUploading] = useState(false)
    const fileInputRef = useRef<HTMLInputElement>(null)

    const isDark = theme === "dark" || (theme === "system" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches)
    const userName = currentUser?.displayName || currentUser?.username || "VoidTalk User"

    // The bio lives on the public profile document.
    useEffect(() => {
        if (!currentUser) return
        return onSnapshot(doc(db, "users", currentUser.uid), snap => {
            const b = snap.data()?.bio
            setBio(typeof b === "string" ? b : "")
        }, () => { /* keep the last value */ })
    }, [currentUser?.uid])

    // Starred messages live in the owner-only private doc (they contain
    // decrypted message text). Older versions stored them on the public
    // profile document — move those over once and delete them there.
    useEffect(() => {
        if (!currentUser) return
        const userRef = doc(db, 'users', currentUser.uid)
        const starredRef = doc(db, 'users', currentUser.uid, 'private', 'starred')

        getDoc(userRef).then(async (snap) => {
            const legacy = snap.exists() ? snap.data().starredMessages : undefined
            if (Array.isArray(legacy)) {
                if (legacy.length > 0 && e2e.ready) {
                    const existing = (await getDoc(starredRef)).data()
                    const current: any[] = existing?.data ? await e2e.openPersonal<any[]>(existing.data, 'starred') : (existing?.starredMessages || [])
                    await setDoc(starredRef, { v: 3, data: await e2e.sealPersonal([...current, ...legacy], 'starred') })
                } else if (legacy.length > 0) {
                    return // try again once encryption is unlocked
                }
                await updateDoc(userRef, { starredMessages: deleteField() })
            }
        }).catch(err => console.error('Starred migration failed', err))

        // The list is sealed with the personal key from the encryption vault.
        // A plaintext list from an older version is sealed once and replaced.
        if (!e2e.ready) return
        let alive = true
        const unsub = onSnapshot(starredRef, async (snap) => {
            const data = snap.data()
            try {
                if (data?.data) {
                    const list = await e2e.openPersonal<any[]>(data.data, 'starred')
                    if (alive) setStarredMessages(list || [])
                } else {
                    const legacy: any[] = data?.starredMessages || []
                    if (alive) setStarredMessages(legacy)
                    if (data) await setDoc(starredRef, { v: 3, data: await e2e.sealPersonal(legacy, 'starred') })
                }
            } catch (err) {
                console.error('Could not read starred messages', err)
            }
        })
        return () => { alive = false; unsub() }
    }, [currentUser?.uid, e2e.ready])

    const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0]
        e.target.value = ""
        if (!file || !currentUser) return
        if (!file.type.startsWith("image/")) { toast.error("Please select an image file."); return }
        if (file.size > 5 * 1024 * 1024) { toast.error("Image must be smaller than 5 MB."); return }

        setUploading(true)
        try {
            const storageRef = ref(storage, `avatars/${currentUser.uid}/${Date.now()}_${file.name}`)
            const uploadTask = uploadBytesResumable(storageRef, file)
            await new Promise<void>((resolve, reject) => uploadTask.on("state_changed", () => { }, reject, () => resolve()))
            const downloadURL = await getDownloadURL(uploadTask.snapshot.ref)
            if (auth.currentUser) await updateProfile(auth.currentUser, { photoURL: downloadURL })
            await updateDoc(doc(db, "users", currentUser.uid), { photoURL: downloadURL })
            await refreshUser?.()
            toast.success(ru ? "Фото обновлено" : "Photo updated")
        } catch (err: any) {
            toast.error(err?.message || "Failed to upload photo")
        } finally {
            setUploading(false)
        }
    }

    const avatar = (size: number) => (
        <div className="relative">
            <button type="button" onClick={() => fileInputRef.current?.click()} aria-label={t('clickToChangeAvatar')}
                className="group relative block rounded-full">
                <UserAvatar id={currentUser?.uid} name={userName} photoURL={currentUser?.photoURL} size={size} />
                <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100">
                    <Camera className="size-7" />
                </span>
                {uploading && <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 text-white"><Loader2 className="size-7 animate-spin" /></span>}
            </button>
            <input type="file" ref={fileInputRef} onChange={handleFileChange} className="hidden" accept="image/*" />
        </div>
    )

    const passphraseDialog = (
        <Dialog open={showPassphrase} onOpenChange={setShowPassphrase}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{ru ? 'Пароль шифрования' : 'Encryption passphrase'}</DialogTitle>
                    <DialogDescription>
                        Your keys will be locked with the new passphrase. Other devices will ask for it next time they open.
                    </DialogDescription>
                </DialogHeader>
                {e2e.ready
                    ? <ChangePassphraseForm onDone={() => { setShowPassphrase(false); toast.success('Passphrase changed') }} />
                    : <p className="text-sm text-muted-foreground">Unlock encryption first.</p>}
            </DialogContent>
        </Dialog>
    )

    const shell = (children: React.ReactNode, slide = "slide-in-from-left-4") => (
        <div className={`absolute inset-0 z-30 flex flex-col bg-background animate-in ${slide} fade-in duration-200`}>
            {children}
        </div>
    )

    if (view === "edit") {
        return shell(
            <EditProfile
                initialName={currentUser?.displayName || currentUser?.username || ""}
                initialBio={bio}
                avatar={avatar(112)}
                onBack={() => setView("main")}
                onSave={async (name, newBio) => {
                    if (auth.currentUser) await updateProfile(auth.currentUser, { displayName: name })
                    await updateDoc(doc(db, "users", currentUser.uid), { displayName: name, bio: newBio })
                    await refreshUser?.()
                    toast.success(ru ? "Профиль обновлён" : "Profile updated")
                    setView("main")
                }}
            />, "slide-in-from-right-4")
    }

    if (view === "starred") {
        return shell(
            <>
                <PanelTopBar title={`${t('starred')} (${starredMessages.length})`} onBack={() => setView("main")} />
                <div className="min-h-0 flex-1 overflow-y-auto pb-24">
                    {starredMessages.length === 0 ? (
                        <div className="flex flex-col items-center justify-center gap-3 px-8 py-20 text-center text-muted-foreground">
                            <span className="flex size-20 items-center justify-center rounded-full bg-card"><Star className="size-9 opacity-40" /></span>
                            <p className="text-[15px]">{t('noStarredYet')}</p>
                        </div>
                    ) : (
                        <Section className="mt-2">
                            {[...starredMessages].reverse().map((starred: any, i: number) => (
                                <button key={i} onClick={() => onGoToStarredMessage?.(starred.chatId, starred.messageId)}
                                    className="flex w-full items-start gap-4 px-4 py-2.5 text-left transition-colors hover:bg-accent/60">
                                    <Star className="mt-0.5 size-5 shrink-0 fill-amber-400 text-amber-400" />
                                    <span className="min-w-0 flex-1">
                                        <span className="flex items-baseline gap-2">
                                            <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{starred.chatName || 'Chat'}</span>
                                            {starred.timestamp && <span className="shrink-0 text-xs text-muted-foreground">{starred.timestamp}</span>}
                                        </span>
                                        <span className="block truncate text-[14px] text-muted-foreground">
                                            {starred.fileType ? (starred.fileType.startsWith('audio/') ? '🎤 Voice message' : '📎 Attachment') : starred.text || '(empty)'}
                                        </span>
                                    </span>
                                </button>
                            ))}
                        </Section>
                    )}
                </div>
            </>, "slide-in-from-right-4")
    }

    return (
        <>
            {passphraseDialog}
            {shell(
                <>
                    <PanelTopBar title={t('settings')} onBack={() => onClose?.()}
                        right={
                            <button onClick={() => setView("edit")} aria-label={ru ? "Изменить" : "Edit profile"} title={ru ? "Изменить" : "Edit profile"}
                                className="flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-accent">
                                <Pencil className="size-5" />
                            </button>
                        } />
                    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-24">
                        <section className="flex flex-col items-center bg-card px-4 pb-5 pt-6 text-center">
                            {avatar(112)}
                            <h1 className="mt-4 max-w-full break-words text-xl font-semibold leading-tight">{userName}</h1>
                            <p className="mt-1 text-sm text-primary">{ru ? "в сети" : "online"}</p>
                        </section>

                        <Section title={ru ? "Аккаунт" : "Account"}>
                            {currentUser?.email && <Row icon={<Mail />} label={ru ? "Эл. почта · видна только вам" : "Email · only visible to you"}>{currentUser.email}</Row>}
                            {currentUser?.username && <Row icon={<AtSign />} label={ru ? "Имя пользователя" : "Username"}>@{currentUser.username}</Row>}
                            <Row icon={<Info />} onClick={() => setView("edit")} label={ru ? "О себе" : "Bio"}>
                                {bio ? <span className="whitespace-pre-wrap">{bio}</span> : <span className="text-primary">{ru ? "Расскажите о себе" : "Add a few words about yourself"}</span>}
                            </Row>
                        </Section>

                        <Section title={ru ? "Настройки" : "Settings"}>
                            <Row icon={<Star />} onClick={() => setView("starred")}
                                right={<span className="text-[15px] text-muted-foreground">{starredMessages.length || ""}</span>}>
                                {t('starred')}
                            </Row>
                            <ToggleRow icon={<Moon />} checked={isDark} onChange={dark => setTheme(dark ? "dark" : "light")}>
                                {t('nightMode')}
                            </ToggleRow>
                            <Row icon={<Globe />} onClick={() => setLang(ru ? 'EN' : 'RU')}
                                right={<span className="text-[15px] font-medium text-primary">{ru ? "Русский" : "English"}</span>}>
                                {t('language')}
                            </Row>
                        </Section>

                        <Section title={ru ? "Конфиденциальность" : "Privacy and security"}>
                            <Row icon={<KeyRound />} onClick={() => setShowPassphrase(true)}
                                label={ru ? "Защищает ваши ключи шифрования" : "Protects your encryption keys"}>
                                {ru ? 'Пароль шифрования' : 'Encryption passphrase'}
                            </Row>
                        </Section>

                        <Section>
                            <Row icon={<LogOut />} danger onClick={() => logout()}>{t('logOut')}</Row>
                        </Section>

                        <p className="flex items-center justify-center gap-1.5 px-4 pt-2 text-center text-xs text-muted-foreground">
                            <ShieldCheck className="size-3.5" /> VoidTalk · end-to-end encrypted
                        </p>
                    </div>
                </>,
            )}
        </>
    )
}

function EditProfile({ initialName, initialBio, avatar, onBack, onSave }: {
    initialName: string
    initialBio: string
    avatar: React.ReactNode
    onBack: () => void
    onSave: (name: string, bio: string) => Promise<void>
}) {
    const { lang, t } = useLanguage()
    const ru = lang === "RU"
    const [name, setName] = useState(initialName)
    const [bio, setBio] = useState(initialBio)
    const [saving, setSaving] = useState(false)
    const dirty = name.trim() !== initialName.trim() || bio.trim() !== initialBio.trim()

    const save = async () => {
        if (!name.trim()) { toast.error(ru ? "Имя не может быть пустым" : "Name can't be empty"); return }
        setSaving(true)
        try { await onSave(name.trim().slice(0, 64), bio.trim().slice(0, BIO_MAX)) }
        catch (err: any) { toast.error(err?.message || "Failed to update profile") }
        finally { setSaving(false) }
    }

    return (
        <>
            <PanelTopBar title={ru ? "Изменить профиль" : "Edit profile"} onBack={onBack} />
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-28">
                <section className="flex flex-col items-center bg-card px-4 pb-5 pt-6">
                    {avatar}
                    <p className="mt-2 text-[13px] text-muted-foreground">{t('clickToChangeAvatar')}</p>
                </section>
                <section className="space-y-5 bg-card px-4 py-4">
                    <label className="block">
                        <span className="text-[13px] font-medium text-primary">{t('displayName')}</span>
                        <input value={name} maxLength={64} onChange={e => setName(e.target.value)}
                            onKeyDown={e => { if (e.key === "Enter") save() }}
                            className="mt-1 h-10 w-full border-b-2 border-border bg-transparent text-[15px] outline-none transition-colors focus:border-primary" />
                    </label>
                    <label className="block">
                        <span className="flex items-baseline justify-between text-[13px] font-medium text-primary">
                            {ru ? "О себе" : "Bio"}
                            <span className="font-normal text-muted-foreground">{BIO_MAX - bio.length}</span>
                        </span>
                        <textarea value={bio} maxLength={BIO_MAX} rows={2} onChange={e => setBio(e.target.value.replace(/\n{2,}/g, "\n"))}
                            className="mt-1 w-full resize-none border-b-2 border-border bg-transparent py-2 text-[15px] outline-none transition-colors focus:border-primary" />
                    </label>
                    <p className="text-[13px] leading-snug text-muted-foreground">
                        {ru ? "Имя, фото и описание видны всем пользователям VoidTalk." : "Your name, photo and bio are visible to everyone on VoidTalk."}
                    </p>
                </section>
            </div>
            <button onClick={save} disabled={!dirty || saving} aria-label={t('saveChanges')}
                className={`absolute bottom-24 right-4 z-10 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-all md:bottom-5 ${!dirty ? "pointer-events-none scale-0 opacity-0" : "scale-100 opacity-100 hover:brightness-110 active:scale-95"}`}>
                {saving ? <Loader2 className="size-6 animate-spin" /> : <Check className="size-6" strokeWidth={2.5} />}
            </button>
        </>
    )
}
