import { useEffect, useState } from "react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"

interface ConfirmOptions {
  title: string
  description?: string
  confirmText?: string
  cancelText?: string
  destructive?: boolean
}
type Pending = ConfirmOptions & { resolve: (ok: boolean) => void }

let show: ((p: Pending) => void) | null = null

/** Promise-based replacement for window.confirm(), styled like the app. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    if (!show) return resolve(window.confirm(options.title))
    show({ ...options, resolve })
  })
}

/** Mount once (in Messenger). */
export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null)
  useEffect(() => {
    show = setPending
    return () => { show = null }
  }, [])

  const close = (ok: boolean) => {
    pending?.resolve(ok)
    setPending(null)
  }

  return (
    <AlertDialog open={!!pending} onOpenChange={open => { if (!open) close(false) }}>
      <AlertDialogContent className="max-w-sm gap-3 p-5 pb-3">
        <AlertDialogHeader>
          <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
          {pending?.description && <AlertDialogDescription>{pending.description}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-row justify-end gap-1">
          <AlertDialogCancel onClick={() => close(false)} className="h-9 rounded-full border-0 bg-transparent px-4 font-semibold text-primary shadow-none hover:bg-primary/10 hover:text-primary focus-visible:ring-0 focus-visible:bg-primary/10">
            {pending?.cancelText || "Cancel"}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => close(true)}
            className={cn("h-9 rounded-full bg-transparent px-4 font-semibold shadow-none",
              pending?.destructive ? "text-red-500 hover:bg-red-500/10" : "text-primary hover:bg-primary/10")}
          >
            {pending?.confirmText || "OK"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
