export declare const quickPollLimits: Readonly<{ question: number; option: number; minOptions: number; maxOptions: number; minDuration: number; maxDuration: number }>;
export declare const quickContestLimits: Readonly<{ keyword: number; minDuration: number; maxDuration: number }>;
export type QuickPollDraft = {
  question: string;
  options: { id: string; name: string; word: string }[];
  duration: number;
  secret: boolean;
  allowChange: boolean;
  showOverlay: boolean;
  source: 'test' | 'twitch';
};
export type QuickContestSetup = {
  mode: 'keyword';
  keyword: string;
  duration: number;
  source: 'test' | 'twitch';
  antiSpam: boolean;
  allowedRoles: ('viewer' | 'subscriber' | 'vip' | 'moderator')[];
};
export declare function parseQuickOptions(text: string): string[];
export declare function buildQuickPollDraft(
  input: { question: string; optionsText: string; duration: number | string; twitchConnected: boolean },
  base?: { secret?: boolean; allowChange?: boolean; showOverlay?: boolean },
): QuickPollDraft;
export declare function buildQuickContestSetup(input: { keyword: string; duration: number | string; twitchConnected: boolean }): QuickContestSetup;
