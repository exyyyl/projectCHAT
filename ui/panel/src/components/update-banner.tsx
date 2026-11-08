import { useEffect, useState } from "react"
import { ArrowDownToLine, Loader2, RotateCw, X } from "lucide-react"

import appIcon from "@/assets/app-icon.png"
import { Button } from "@/components/ui/button"
import { useToast } from "@/components/ui/toast"

/** Small card in the corner that offers a new version; state lives in the desktop shell. */
export function UpdateBanner({ onOpenUpdates }: { onOpenUpdates: () => void }) {
  const showToast = useToast()
  const [notice, setNotice] = useState<DesktopUpdateNotice | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const bridge = window.streamPollsDesktop
    if (!bridge?.getUpdateNotice || !bridge.onUpdateNotice) return
    let active = true
    void bridge
      .getUpdateNotice()
      .then((value) => active && setNotice(value))
      .catch(() => {})
    const unsubscribe = bridge.onUpdateNotice((value) => {
      if (active) setNotice(value)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  if (!notice?.visible) return null
  const bridge = window.streamPollsDesktop
  const run = async (action: () => Promise<unknown> | undefined) => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      showToast({
        message:
          error instanceof Error ? error.message : "Не удалось обновить Cue",
        tone: "error",
      })
    } finally {
      setBusy(false)
    }
  }
  const downloading = notice.phase === "downloading"
  const ready = notice.phase === "ready"
  const title = ready
    ? `Версия ${notice.version} готова`
    : downloading
      ? `Загрузка ${notice.version}…`
      : `Доступна версия ${notice.version}`
  const description = ready
    ? "Cue перезапустится — проверьте, что эфир не идёт."
    : downloading
      ? `${notice.progress}%`
      : notice.channel === "beta"
        ? `Бета-версия. Сейчас установлена ${notice.currentVersion}.`
        : `Сейчас установлена ${notice.currentVersion}.`

  return (
    <aside
      role="status"
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 w-[22rem] max-w-[calc(100vw-2rem)] rounded-2xl border border-border-subtle bg-surface-raised p-4 shadow-xl"
    >
      <div className="flex gap-3">
        <img src={appIcon} alt="" className="size-10 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          {downloading && (
            <div
              className="mt-2 h-1 overflow-hidden rounded-full bg-foreground/10"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={notice.progress}
            >
              <div
                className="h-full rounded-full bg-brand transition-[width]"
                style={{ width: `${notice.progress}%` }}
              />
            </div>
          )}
        </div>
        {!downloading && !ready && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Скрыть для этой версии"
            title="Скрыть для этой версии"
            className="-mt-1 -mr-1 shrink-0 text-muted-foreground"
            onClick={() =>
              void run(() => bridge?.dismissUpdateNotice?.(notice.version))
            }
          >
            <X />
          </Button>
        )}
      </div>
      {!downloading && (
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onOpenUpdates}>
            Подробнее
          </Button>
          {!ready && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(() => bridge?.snoozeUpdateNotice?.(notice.version))
              }
            >
              Позже
            </Button>
          )}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void run(() => bridge?.applyUpdateNotice?.())}
          >
            {busy ? (
              <Loader2 className="animate-spin" />
            ) : ready ? (
              <RotateCw />
            ) : (
              <ArrowDownToLine />
            )}
            {ready ? "Перезапустить" : "Обновить"}
          </Button>
        </div>
      )}
    </aside>
  )
}
