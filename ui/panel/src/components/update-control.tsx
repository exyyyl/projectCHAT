import { useEffect, useState } from "react"
import { Download, LoaderCircle, RefreshCw, RotateCw } from "lucide-react"

import appIcon from "@/assets/app-icon.png"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { useToast } from "@/components/ui/toast"

export function UpdateSettings() {
  const toast = useToast()
  const bridge = window.streamPollsDesktop
  const [update, setUpdate] = useState<DesktopUpdateState | null>(null)
  const [failedToLoad, setFailedToLoad] = useState(false)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (!bridge) return
    let active = true
    const unsubscribe = bridge.onUpdateState((state) => {
      if (active) setUpdate(state)
    })
    void bridge
      .getInfo()
      .then(({ update: state }) => {
        if (active) setUpdate((current) => current ?? state)
      })
      .catch(() => {
        if (active) setFailedToLoad(true)
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [bridge])

  if (!bridge)
    return (
      <p className="text-sm text-muted-foreground">
        Обновления доступны в приложении Cue.
      </p>
    )
  if (!update)
    return failedToLoad ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Не удалось загрузить сведения об обновлениях.
      </p>
    ) : (
      <Skeleton
        className="h-12 w-full max-w-sm"
        aria-label="Загрузка сведений об обновлениях"
      />
    )

  const ready = update.phase === "ready"
  const available = update.phase === "available"
  const checking = update.phase === "checking"
  const downloading = update.phase === "downloading"
  const unavailable =
    update.phase === "development" || update.phase === "unconfigured"
  const busy = pending || checking || downloading
  const ActionIcon =
    checking || downloading
      ? LoaderCircle
      : ready
        ? RotateCw
        : available
          ? Download
          : RefreshCw
  const actionLabel = checking
    ? "Проверяем…"
    : downloading
      ? `Загрузка ${update.progress}%`
      : ready
        ? "Перезапустить и обновить"
        : available
          ? "Скачать обновление"
          : "Проверить обновления"
  const run = async () => {
    setPending(true)
    try {
      if (ready) await bridge.installUpdate()
      else
        setUpdate(
          await (available ? bridge.downloadUpdate() : bridge.checkForUpdates())
        )
    } catch (error) {
      toast({
        message:
          error instanceof Error ? error.message : "Не удалось обновить Cue.",
        tone: "error",
      })
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <img src={appIcon} alt="" className="size-10 shrink-0 rounded-xl" />
        <div>
          <p className="text-sm font-medium">Cue {update.currentVersion}</p>
          <p role="status" className="text-sm text-muted-foreground">
            {update.message ||
              (update.availableVersion
                ? `Доступна версия ${update.availableVersion}`
                : "Cue проверяет обновления автоматически.")}
          </p>
        </div>
      </div>
      {downloading && (
        <progress
          className="h-1 w-full accent-brand"
          aria-label="Загрузка обновления"
          max={100}
          value={update.progress}
        />
      )}
      <div className="flex flex-wrap gap-2">
        {!unavailable && (
          <Button size="sm" disabled={busy} onClick={() => void run()}>
            <ActionIcon
              className={checking || downloading ? "animate-spin" : undefined}
            />
            {actionLabel}
          </Button>
        )}
        {update.releaseNotes.length > 0 && (
          <Dialog>
            <DialogTrigger asChild>
              <Button size="sm" variant="ghost">
                Что нового
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Что нового</DialogTitle>
                <DialogDescription>
                  Версия {update.availableVersion || update.currentVersion}
                </DialogDescription>
              </DialogHeader>
              <ul className="space-y-2 text-sm text-muted-foreground">
                {update.releaseNotes.map((note, index) => (
                  <li key={`${index}-${note}`}>{note}</li>
                ))}
              </ul>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </div>
  )
}
