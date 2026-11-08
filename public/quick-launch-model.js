// Builds server commands for the tray "Быстрый запуск" window.
// Limits mirror validateDraft (server/polls.mjs) and validateContestSetup (server/contest.mjs).

export const quickPollLimits = Object.freeze({ question: 100, option: 40, minOptions: 2, maxOptions: 6, minDuration: 10, maxDuration: 3600 });
export const quickContestLimits = Object.freeze({ keyword: 32, minDuration: 10, maxDuration: 3600 });

const fail = message => { const error = new Error(message); error.name = 'QuickLaunchError'; throw error; };
const duration = value => {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < quickPollLimits.minDuration || seconds > quickPollLimits.maxDuration) fail('Укажите время от 10 до 3600 секунд.');
  return seconds;
};

/** Splits the options textarea: one option per line, blank lines ignored. */
export function parseQuickOptions(text) {
  return String(text ?? '').split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
}

/**
 * Turns the quick form into a poll draft. Viewers vote with the option number,
 * so keywords stay unique and short. Other settings come from the saved draft.
 */
export function buildQuickPollDraft({ question, optionsText, duration: seconds, twitchConnected }, base = {}) {
  const title = String(question ?? '').trim();
  if (!title || title.length > quickPollLimits.question) fail('Вопрос должен содержать от 1 до 100 символов.');
  const names = parseQuickOptions(optionsText);
  if (names.length < quickPollLimits.minOptions || names.length > quickPollLimits.maxOptions) fail('Добавьте от 2 до 6 вариантов — по одному в строке.');
  const long = names.findIndex(name => name.length > quickPollLimits.option);
  if (long >= 0) fail(`Вариант ${long + 1} длиннее 40 символов.`);
  return {
    question: title,
    options: names.map((name, index) => ({ id: String(index + 1), name, word: String(index + 1) })),
    duration: duration(seconds),
    secret: base.secret === true,
    allowChange: base.allowChange === true,
    showOverlay: base.showOverlay !== false,
    source: twitchConnected ? 'twitch' : 'test',
  };
}

/** Turns the quick form into a keyword contest setup for POST /api/contest. */
export function buildQuickContestSetup({ keyword, duration: seconds, twitchConnected }) {
  const word = String(keyword ?? '').trim();
  if (!word) fail('Добавьте слово для участия.');
  if (/\s/u.test(word)) fail('Слово для участия должно быть без пробелов.');
  if (word.length > quickContestLimits.keyword) fail('Слово для участия — до 32 символов.');
  return {
    mode: 'keyword',
    keyword: word,
    duration: duration(seconds),
    source: twitchConnected ? 'twitch' : 'test',
    antiSpam: false,
    allowedRoles: ['viewer', 'subscriber', 'vip', 'moderator'],
  };
}
