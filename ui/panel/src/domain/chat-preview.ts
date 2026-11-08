import type { ChatBadgeAsset, ChatMessage } from "./chat"

export const chatPreviewSamples = [
  ["regular", "Демонстрация"],
  ["long", "Длинное сообщение"],
  ["word", "Текст без пробелов"],
  ["link", "Длинная ссылка"],
  ["emotes", "Много смайликов"],
] as const
export type ChatPreviewKind = (typeof chatPreviewSamples)[number][0]

const names = [
  "ae_evsoul",
  "kyst21",
  "marinaeslichto",
  "limaaay",
  "peachysoul",
  "exyyyl",
]
const longMessage = `Вот такая хуйня собачка Вот такая соба хуйнячка Вот такачка соба хуйня Такаватачка соба хуйня Соба такая хуй вотня Хуй собаня вот такачка Вот собаня хуй такачка Такаватая хуй собанячка Такабачья хуй соба вотня Така хуйная соба вотбачка Собаватая хуй такабачка Вотбачья хуй тока собаня Хуй собая такавотнячка Хуй такачка соба вотня`
const texts = [
  "Kappa",
  "За додобоны продам душу!",
  "Трудные времена создают сильных котят",
  "Я тебя могну, мо-мо-могну",
  longMessage,
  "халёу евринян!",
]
const colors = [
  "#d9a7ff",
  "#78d5c8",
  "#b9d88a",
  "#ffbb82",
  "#8cbcff",
  "#f1a5bb",
]

// Demo authors carry typical Twitch roles so badge settings are visible in
// the editor. Keys match the Twitch badge catalog ("set/version").
const badgeSets: ChatMessage["badges"][] = [
  [
    { setId: "moderator", id: "1" },
    { setId: "subscriber", id: "0" },
  ],
  [{ setId: "vip", id: "1" }],
  [{ setId: "subscriber", id: "0" }],
  [],
  [{ setId: "moderator", id: "1" }],
  [
    { setId: "broadcaster", id: "1" },
    { setId: "subscriber", id: "0" },
  ],
]

const badgeIcon = (background: string, path: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><rect width="18" height="18" rx="4" fill="${background}"/><path d="${path}" fill="#fff"/></svg>`
  )}`

/**
 * Simple stand-in badge images, used when the Twitch catalog is unavailable
 * (offline or not signed in). Real badges replace them when loaded.
 */
export const chatPreviewBadges: Record<string, ChatBadgeAsset> = {
  "broadcaster/1": {
    title: "Стример",
    url: badgeIcon("#e5484d", "M4 6h7v6H4zM11.5 8.2 14 6.5v5l-2.5-1.7z"),
  },
  "moderator/1": {
    title: "Модератор",
    url: badgeIcon(
      "#2fa36b",
      "M9 3.5 14 5.5v3.2c0 3-2.1 5.1-5 5.8-2.9-.7-5-2.8-5-5.8V5.5z"
    ),
  },
  "vip/1": {
    title: "VIP",
    url: badgeIcon("#d6409f", "M9 4 13.5 8 9 14 4.5 8z"),
  },
  "subscriber/0": {
    title: "Подписчик",
    url: badgeIcon(
      "#8b5cf6",
      "m9 3.8 1.6 3.3 3.6.5-2.6 2.5.6 3.6L9 12l-3.2 1.7.6-3.6-2.6-2.5 3.6-.5z"
    ),
  },
}

// Editor-only fixtures never enter the archive or the Twitch send queue.
export function createChatPreviewMessage(
  id: number,
  kind: ChatPreviewKind = "regular",
  now = Date.now()
): ChatMessage {
  const index =
    kind === "long" ? names.indexOf("peachysoul") : (id - 1) % names.length
  const text =
    kind === "long"
      ? longMessage
      : kind === "word"
        ? "ОченьДлинноеСообщениеБезПробелов".repeat(20).slice(0, 500)
        : kind === "link"
          ? "https://example.com/" + "long-stream-message-".repeat(24)
          : kind === "emotes"
            ? Array(40).fill("Kappa").join(" ")
            : texts[index]
  return {
    id,
    kind: "message",
    activityType: "",
    viewerId: `demo:${index}`,
    viewerName: names[index],
    viewerLogin: names[index].toLowerCase(),
    text,
    roles: [],
    badges: badgeSets[index],
    nameColor: colors[index],
    cheerBits: 0,
    sentAt: now,
    emotes:
      kind === "emotes"
        ? Array.from({ length: 40 }, (_, i) => ({
            start: i * 6,
            end: i * 6 + 5,
            id: "25",
          }))
        : text === "Kappa"
          ? [{ start: 0, end: 5, id: "25" }]
          : [],
  }
}
