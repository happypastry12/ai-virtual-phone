import { kvGet } from "./kv-db";

export type CharacterTimeContext = {
  systemTime: string;
  systemWeekday: string;
  systemTimeZone: string;
  characterTime: string;
  characterWeekday: string;
  characterTimeZone: string;
  timeContext: string;
  hasDifference: boolean;
  /**
   * 提示词里所有时间戳（聊天记录、朋友圈、日记……）统一换算到的时区。
   * 角色设了时区时就是角色时区，模型从头到尾只看到一套钟。
   */
  promptTimeZone: string;
};

export type CharacterTimeContextOptions = {
  /** 是否额外告诉角色「用户那边现在几点」；不传时读设置（默认关）。 */
  shareUserTime?: boolean;
};

export type GroupTimeMember = {
  name: string;
  timeZone?: string | null;
};

const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

type DateParts = {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
};

function readTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function getSystemTimeZone(): string {
  return readTimeZone();
}

export function normalizeTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const timeZone = value.trim();
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
    return timeZone;
  } catch {
    return undefined;
  }
}

function getDateParts(date: Date, timeZone: string): DateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const values: Partial<DateParts> = {};
  for (const part of formatter.formatToParts(date)) {
    if (
      part.type === "year"
      || part.type === "month"
      || part.type === "day"
      || part.type === "hour"
      || part.type === "minute"
      || part.type === "second"
    ) {
      values[part.type] = part.value;
    }
  }
  return {
    year: values.year || "0000",
    month: values.month || "01",
    day: values.day || "01",
    hour: values.hour || "00",
    minute: values.minute || "00",
    second: values.second || "00",
  };
}

export function formatZonedPromptTimestamp(date: Date, timeZone: string, includeTimeZone = false): string {
  const parts = getDateParts(date, timeZone);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}${includeTimeZone ? ` ${timeZone}` : ""}`;
}

export function formatZonedChineseDateTime(date: Date, timeZone: string): string {
  const parts = getDateParts(date, timeZone);
  return `${Number(parts.year)}年${Number(parts.month)}月${Number(parts.day)}日${parts.hour}:${parts.minute}`;
}

export function getZonedWeekday(date: Date, timeZone: string): string {
  try {
    const label = new Intl.DateTimeFormat("zh-CN", { timeZone, weekday: "long" }).format(date);
    return label || WEEKDAYS[0];
  } catch {
    return WEEKDAYS[date.getDay()];
  }
}

export function hasTimeZoneDifference(date: Date, characterTimeZone: string, systemTimeZone = getSystemTimeZone()): boolean {
  const systemParts = getDateParts(date, systemTimeZone);
  const characterParts = getDateParts(date, characterTimeZone);
  return systemParts.year !== characterParts.year
    || systemParts.month !== characterParts.month
    || systemParts.day !== characterParts.day
    || systemParts.hour !== characterParts.hour
    || systemParts.minute !== characterParts.minute;
}

/**
 * 设置 →「让角色知道我这边的时间」（chat app settings 的 shareUserLocalTime，默认关）。
 * 直接读 KV：chat-storage 依赖 character-storage → 本文件，import chat-storage 会成环。
 */
const CHAT_SETTINGS_KEY = "ai_phone_chat_settings_v1";

export function isUserLocalTimeShared(): boolean {
  try {
    const raw = kvGet(CHAT_SETTINGS_KEY);
    if (!raw) return false;
    return (JSON.parse(raw) as { shareUserLocalTime?: unknown })?.shareUserLocalTime === true;
  } catch {
    return false;
  }
}

/** 「日本标准时间」这类人话时区名；拿不到就退回 IANA 名。 */
export function getTimeZoneDisplayName(timeZone: string, date = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat("zh-CN", { timeZone, timeZoneName: "long" })
      .formatToParts(date)
      .find(item => item.type === "timeZoneName");
    if (part?.value && !/^(GMT|UTC)[+-]/.test(part.value)) return part.value;
  } catch {
    // ignore
  }
  return timeZone;
}

function getZoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = getDateParts(date, timeZone);
  const asUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second),
  );
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** 「对方」的钟和「你」的钟差多少：比你早/晚 N 小时。 */
function describeZoneGap(selfTimeZone: string, otherTimeZone: string, date: Date): string {
  const diff = getZoneOffsetMinutes(date, otherTimeZone) - getZoneOffsetMinutes(date, selfTimeZone);
  if (diff === 0) return "和你是同一时间";
  const abs = Math.abs(diff);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  const span = minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  return diff < 0 ? `比你晚 ${span}` : `比你早 ${span}`;
}

/** 角色在提示词里用的时区：设了时区就用角色时区，否则跟随系统。 */
export function getCharacterPromptTimeZone(timeZone?: string | null): string {
  return normalizeTimeZone(timeZone) || getSystemTimeZone();
}

/**
 * 返回一个 Date，它的「本地」年月日时分等于 timeZone 的当地时间，
 * 给只会用 getHours()/getDate() 的老代码（日程、宏）按角色时区取值。
 */
export function getZonedWallClockDate(date: Date, timeZone?: string | null): Date {
  const zone = normalizeTimeZone(timeZone);
  if (!zone) return date;
  const parts = getDateParts(date, zone);
  return new Date(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second), date.getMilliseconds(),
  );
}

const OWN_CLOCK_RULE = "这就是你此刻真实的时间：作息、问候、早中晚、今天/昨天/明天，以及发朋友圈、写日记时提到的时间，一律以它为准。";

function buildUserTimeLine(selfTimeZone: string, systemTimeZone: string, now: Date): string {
  const userTime = formatZonedChineseDateTime(now, systemTimeZone);
  const userWeekday = getZonedWeekday(now, systemTimeZone);
  return `对方那边（${getTimeZoneDisplayName(systemTimeZone, now)}）现在是${userTime}，${userWeekday}，${describeZoneGap(selfTimeZone, systemTimeZone, now)}。只在聊到对方的作息或时差时参考，别当成你自己的时间。`;
}

export function buildCharacterTimeContext(
  timeZone?: string | null,
  now = new Date(),
  options?: CharacterTimeContextOptions,
): CharacterTimeContext {
  const systemTimeZone = getSystemTimeZone();
  const systemTime = formatZonedChineseDateTime(now, systemTimeZone);
  const systemWeekday = getZonedWeekday(now, systemTimeZone);
  const normalizedTimeZone = normalizeTimeZone(timeZone);
  const hasDifference = normalizedTimeZone ? hasTimeZoneDifference(now, normalizedTimeZone, systemTimeZone) : false;

  if (!normalizedTimeZone || !hasDifference) {
    return {
      systemTime,
      systemWeekday,
      systemTimeZone,
      characterTime: "",
      characterWeekday: "",
      characterTimeZone: "",
      timeContext: `当前时间：${systemTime}，${systemWeekday}`,
      hasDifference: false,
      promptTimeZone: systemTimeZone,
    };
  }

  // 角色有自己的时区：只给角色当地的钟，聊天记录等时间戳也换算过去（见 prompt-time）。
  // 用户这边的时间默认不给，免得模型把两套钟混着用（比如按用户的早晨发「おはよう」）。
  const characterTime = formatZonedChineseDateTime(now, normalizedTimeZone);
  const characterWeekday = getZonedWeekday(now, normalizedTimeZone);
  const lines = [
    `当前时间：${characterTime}，${characterWeekday}（你所在地的时间，${getTimeZoneDisplayName(normalizedTimeZone, now)}）`,
    OWN_CLOCK_RULE,
    "下面所有记录里的时间，也都已经换算成你所在地的时间。",
  ];
  if (options?.shareUserTime ?? isUserLocalTimeShared()) {
    lines.push(buildUserTimeLine(normalizedTimeZone, systemTimeZone, now));
  }
  return {
    systemTime,
    systemWeekday,
    systemTimeZone,
    characterTime,
    characterWeekday,
    characterTimeZone: normalizedTimeZone,
    timeContext: lines.join("\n"),
    hasDifference: true,
    promptTimeZone: normalizedTimeZone,
  };
}

/**
 * 群聊：所有人同一个时区时，就按那个时区当「群里的钟」；
 * 时区不一时列出每个人的当地时间，记录里的时间统一按人数最多的那个时区显示。
 * 没设时区的成员算跟随系统时间。
 */
export function buildGroupTimeContext(
  members: GroupTimeMember[],
  now = new Date(),
  options?: CharacterTimeContextOptions,
): CharacterTimeContext {
  const systemTimeZone = getSystemTimeZone();
  const systemTime = formatZonedChineseDateTime(now, systemTimeZone);
  const systemWeekday = getZonedWeekday(now, systemTimeZone);
  const base = {
    systemTime,
    systemWeekday,
    systemTimeZone,
    characterTime: "",
    characterWeekday: "",
    characterTimeZone: "",
  };

  const resolved = members.map(member => ({ name: member.name, zone: normalizeTimeZone(member.timeZone) || systemTimeZone }));
  const clockOf = (zone: string) => formatZonedPromptTimestamp(now, zone);
  const tally = new Map<string, { zone: string; count: number; first: number }>();
  resolved.forEach((member, index) => {
    const key = clockOf(member.zone);
    const hit = tally.get(key);
    if (hit) hit.count += 1;
    else tally.set(key, { zone: member.zone, count: 1, first: index });
  });
  const reference = [...tally.values()].sort((a, b) => b.count - a.count || a.first - b.first)[0]?.zone || systemTimeZone;
  const allSameClock = tally.size <= 1;
  const referenceIsSystem = clockOf(reference) === clockOf(systemTimeZone);

  if (allSameClock && referenceIsSystem) {
    return { ...base, timeContext: `当前时间：${systemTime}，${systemWeekday}`, hasDifference: false, promptTimeZone: systemTimeZone };
  }

  const share = options?.shareUserTime ?? isUserLocalTimeShared();
  const referenceName = getTimeZoneDisplayName(reference, now);
  const lines: string[] = [];
  if (allSameClock) {
    lines.push(
      `当前时间：${formatZonedChineseDateTime(now, reference)}，${getZonedWeekday(now, reference)}（群里所有人所在地的时间，${referenceName}）`,
      OWN_CLOCK_RULE,
      "下面所有记录里的时间，也都已经换算成这个时间。",
    );
  } else {
    lines.push(
      "群成员各自的当地时间：",
      ...resolved.map(member => `${member.name}：${formatZonedChineseDateTime(now, member.zone)}，${getZonedWeekday(now, member.zone)}（${getTimeZoneDisplayName(member.zone, now)}）`),
      "判断每个人的作息、问候、早中晚时，用他自己的当地时间。",
      `下面记录里的时间，统一按${referenceName}显示。`,
    );
  }
  if (share && !referenceIsSystem) lines.push(buildUserTimeLine(reference, systemTimeZone, now));

  return { ...base, timeContext: lines.join("\n"), hasDifference: true, promptTimeZone: reference };
}
