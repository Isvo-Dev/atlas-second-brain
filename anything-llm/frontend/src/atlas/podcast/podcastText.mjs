// Times in words, and the text of a podcast episode in parts the reader can show.

/** 245 → "4:05", 3845 → "1:04:05" */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const pad = (n) => String(n).padStart(2, "0");
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** 400 → "about 7 minutes" */
export function inWords(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "less than a minute";
  const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (minutes < 60) return `about ${count(minutes, "minute")}`;
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return `about ${count(hours, "hour")}${rest ? ` and ${count(rest, "minute")}` : ""}`;
}

const TIMED = /^(?:- )?\[(?:(\d+):)?(\d{1,3}):(\d{2})\] (.*)$/;

/**
 * The saved text of an episode as sections. A line that starts with a time has `seconds`.
 * @returns {{title: string, isTranscript: boolean, lines: {seconds: number|null, text: string}[]}[]}
 */
export function readEpisode(text) {
  const sections = [{ title: "", isTranscript: false, lines: [] }];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^# /.test(line)) continue;
    const title = /^## (.*)$/.exec(line)?.[1];
    if (title) {
      const isTranscript = /transcript/i.test(title);
      sections.push({ title, isTranscript, lines: [] });
      continue;
    }
    const [, hours = 0, minutes, seconds, said] = TIMED.exec(line) ?? [];
    sections.at(-1).lines.push(
      said === undefined
        ? { seconds: null, text: line.replace(/^- /, "") }
        : {
            seconds: hours * 3600 + minutes * 60 + Number(seconds),
            text: said,
          }
    );
  }
  return sections.filter(({ lines }) => lines.length);
}

/** Which line is being said at this second, or -1 before the first. */
export function lineAt(lines, second) {
  return lines.findLastIndex(
    ({ seconds }) => seconds !== null && seconds <= second + 0.3
  );
}
