import { useEffect, useState, type FormEvent } from "react"
import { Check, ListChecks, Gift, Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  buildQuickContestSetup,
  buildQuickPollDraft,
} from "../../../../public/quick-launch-model.js"

type TwitchSnapshot = { phase: string; displayName?: string; login?: string }
type PollStateSnapshot = {
  draftRevision: number
  draft: { secret?: boolean; allowChange?: boolean; showOverlay?: boolean }
  poll: { status: string } | null
}
type Status = { tone: "idle" | "busy" | "success" | "error"; message: string }

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Poll-Client": "panel",
          },
          body: JSON.stringify(body),
        }),
  })
  const data = (await response.json().catch(() => ({}))) as {
    error?: string
  }
  if (!response.ok)
    throw new Error(data.error || "Не удалось выполнить команду.")
  return data as T
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Не удалось выполнить команду."

export function QuickLaunch() {
  const [twitch, setTwitch] = useState<TwitchSnapshot | null>(null)
  const [question, setQuestion] = useState("")
  const [optionsText, setOptionsText] = useState("")
  const [pollDuration, setPollDuration] = useState("60")
  const [keyword, setKeyword] = useState("")
  const [contestDuration, setContestDuration] = useState("60")
  const [status, setStatus] = useState<Status>({ tone: "idle", message: "" })
  const connected = twitch?.phase === "connected"

  useEffect(() => {
    let active = true
    const load = () =>
      request<TwitchSnapshot>("/api/twitch")
        .then((value) => active && setTwitch(value))
        .catch(() => active && setTwitch(null))
    void load()
    const timer = window.setInterval(load, 5000)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") window.close()
    }
    window.addEventListener("keydown", onKey)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener("keydown", onKey)
    }
  }, [])

  const finish = (message: string) => {
    setStatus({ tone: "success", message })
    window.setTimeout(() => window.close(), 1400)
  }

  const startPoll = async (event: FormEvent) => {
    event.preventDefault()
    setStatus({ tone: "busy", message: "" })
    try {
      const state = await request<PollStateSnapshot>("/api/state")
      if (state.poll?.status === "running")
        throw new Error("Сначала завершите текущий опрос.")
      const draft = buildQuickPollDraft(
        {
          question,
          optionsText,
          duration: pollDuration,
          twitchConnected: connected,
        },
        state.draft
      )
      await request("/api/command", {
        type: "start",
        draft,
        draftRevision: state.draftRevision,
      })
      finish(
        connected
          ? "Опрос запущен. Зрители голосуют номером варианта."
          : "Тестовый опрос запущен: Twitch не подключён."
      )
    } catch (error) {
      setStatus({ tone: "error", message: errorText(error) })
    }
  }

  const startContest = async (event: FormEvent) => {
    event.preventDefault()
    setStatus({ tone: "busy", message: "" })
    try {
      const setup = buildQuickContestSetup({
        keyword,
        duration: contestDuration,
        twitchConnected: connected,
      })
      await request("/api/contest", { type: "start", setup })
      finish(
        connected
          ? `Конкурс запущен. Слово для участия: ${setup.keyword}`
          : "Тестовый конкурс запущен: Twitch не подключён."
      )
    } catch (error) {
      setStatus({ tone: "error", message: errorText(error) })
    }
  }

  const busy = status.tone === "busy"
  const footer = (
    <>
      {status.message && (
        <p
          role={status.tone === "error" ? "alert" : "status"}
          className={
            status.tone === "error"
              ? "text-sm text-destructive"
              : "flex items-center gap-2 text-sm text-brand"
          }
        >
          {status.tone === "success" && <Check className="size-4" />}
          {status.message}
        </p>
      )}
    </>
  )

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="flex items-center justify-between gap-3 px-5 pt-5 pb-3">
        <div>
          <h1 className="text-base font-semibold">Быстрый запуск</h1>
          <p className="text-xs text-muted-foreground">
            {connected
              ? `Twitch: ${twitch?.displayName || twitch?.login || "подключён"}`
              : "Twitch не подключён — запуск будет тестовым"}
          </p>
        </div>
        <span
          aria-hidden
          className={`size-2 rounded-full ${connected ? "bg-brand" : "bg-muted-foreground/40"}`}
        />
      </header>
      <Tabs
        defaultValue="poll"
        className="min-h-0 flex-1"
        onValueChange={() => setStatus({ tone: "idle", message: "" })}
      >
        <TabsList>
          <TabsTrigger value="poll" className="gap-2">
            <ListChecks className="size-4" />
            Опрос
          </TabsTrigger>
          <TabsTrigger value="contest" className="gap-2">
            <Gift className="size-4" />
            Конкурс
          </TabsTrigger>
        </TabsList>
        <TabsContent value="poll">
          <form className="space-y-4 p-5" onSubmit={startPoll}>
            <label className="block space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">
                Вопрос
              </span>
              <Input
                autoFocus
                maxLength={100}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="Во что играем дальше?"
              />
            </label>
            <label className="block space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">
                Варианты — по одному в строке, от 2 до 6
              </span>
              <Textarea
                rows={5}
                value={optionsText}
                onChange={(event) => setOptionsText(event.target.value)}
                placeholder={"Minecraft\nValorant"}
              />
            </label>
            <label className="block space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">
                Длительность, секунд
              </span>
              <Input
                type="number"
                min={10}
                max={3600}
                value={pollDuration}
                onChange={(event) => setPollDuration(event.target.value)}
              />
            </label>
            {footer}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Запустить опрос
            </Button>
          </form>
        </TabsContent>
        <TabsContent value="contest">
          <form className="space-y-4 p-5" onSubmit={startContest}>
            <label className="block space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">
                Слово для участия
              </span>
              <Input
                maxLength={32}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="!участвую"
              />
            </label>
            <label className="block space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">
                Время набора, секунд
              </span>
              <Input
                type="number"
                min={10}
                max={3600}
                value={contestDuration}
                onChange={(event) => setContestDuration(event.target.value)}
              />
            </label>
            {footer}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              Запустить конкурс
            </Button>
          </form>
        </TabsContent>
      </Tabs>
    </div>
  )
}
