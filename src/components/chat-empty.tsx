import { MessageCircle } from "lucide-react"
import { useLanguage } from "../contexts/LanguageContext"

export function ChatEmpty() {
  const { t } = useLanguage()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-background">
      <div className="flex size-16 items-center justify-center rounded-full bg-primary/10">
        <MessageCircle className="size-8 text-primary" />
      </div>
      <p className="rounded-full bg-card px-4 py-1.5 text-sm font-medium text-muted-foreground shadow-sm">
        {t('selectChat')}
      </p>
    </div>
  )
}
