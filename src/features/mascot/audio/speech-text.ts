import { sanitizeGeneratedText } from "../core/text-quality";

const FIRST_CLAUSE_CHARS = 30;
const FOLLOWUP_TARGET_CHARS = 44;
const SHORT_SENTENCE_WAIT_MS = 350;

function closingMarker(
  text: string,
  start: number,
  open: string,
  close: string,
) {
  let depth = 1;
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === "\\") {
      index += 1;
    } else if (text[index] === open) {
      depth += 1;
    } else if (text[index] === close && --depth === 0) {
      return index;
    }
  }
  return -1;
}

// 每次只投影确定的 Markdown 前缀。括号、代码围栏和链接可以跨多个网络分块。
function visibleSpeechText(markdown: string, finished: boolean) {
  const markers =
    /(^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+)?(?:`{3,}|~{3,}))|(`+)|(!?\[)|(<(?=[A-Za-z!/?]|$))/gm;
  let visible = "";
  let cursor = 0;
  let complete = true;
  for (
    let match = markers.exec(markdown);
    match;
    match = markers.exec(markdown)
  ) {
    const start = match.index;
    let end = markers.lastIndex;
    visible += markdown.slice(cursor, start);
    complete = false;

    if (match[1]) {
      const fence = match[1].match(/[`~]+$/u)![0];
      const delimiter = new RegExp(
        `^[ \\t]*(?:>[ \\t]*)*${fence[0]}{${fence.length},}[ \\t]*(?:\\r?\\n|${finished ? "$" : "(?!)"})`,
        "gm",
      );
      delimiter.lastIndex = end;
      const close = delimiter.exec(markdown);
      if (!close) {
        if (finished) visible += " 代码片段已省略。 ";
        break;
      }
      visible += " 代码片段已省略。 ";
      end = delimiter.lastIndex;
    } else if (match[2]) {
      const close = markdown.indexOf(match[2], end);
      if (close < 0) break;
      visible += markdown.slice(end, close);
      end = close + match[2].length;
    } else if (match[3]) {
      const bracket = closingMarker(markdown, end - 1, "[", "]");
      if (bracket < 0 || (bracket + 1 === markdown.length && !finished)) break;
      if (markdown[bracket + 1] === "(") {
        const close = closingMarker(markdown, bracket + 1, "(", ")");
        if (close < 0) break;
        end = close + 1;
      } else {
        end = bracket + 1;
      }
      if (match[3] === "[") {
        visible += visibleSpeechText(markdown.slice(start + 1, bracket), true);
      }
    } else {
      // 英文变量后的 a<b 是比较式，不能把余下正文当作一个未闭合的标签。
      const comparison = /[\w)]/u.test(markdown.charAt(start - 1));
      const close = markdown.indexOf(">", end);
      const tagBody = markdown.slice(end, close < 0 ? undefined : close);
      const looksLikeTag =
        !comparison && !/[<\r\n\p{Script=Han}]/u.test(tagBody);
      if (looksLikeTag && close >= 0) {
        end = close + 1;
      } else {
        if (looksLikeTag && !finished) break;
        visible += "<";
      }
    }

    cursor = end;
    markers.lastIndex = end;
    complete = true;
  }
  if (complete) visible += markdown.slice(cursor);
  // ASCII 的感叹号也可能是下一块 Markdown 图片的开头。
  if (!finished && complete && visible.endsWith("!"))
    visible = visible.slice(0, -1);
  return visible
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*(?:[-+*>]|\d+[.)])[ \t]+/gm, "")
    .replace(/https?:\/\/[^\s。！？；，、]+/gu, "")
    .replace(/[|*_~]/g, "")
    .replace(/\s+/g, " ")
    .trimStart();
}

function sentenceEnds(text: string) {
  return Array.from(
    text.matchAll(/[。！？!?；;]+[”’"'）)】》」』]*|\.(?=\s)/gu),
    ({ index, 0: match }) => index + match.length,
  );
}

export class SpeechTextBuffer {
  private markdown = "";
  private offset = 0;
  private finished = false;
  private wake?: () => void;

  constructor(
    private readonly maxChars: number,
    private readonly signal: AbortSignal,
  ) {}

  append(delta: string) {
    if (!this.finished && !this.signal.aborted) {
      this.markdown += delta;
      this.wake?.();
    }
  }

  finish() {
    this.finished = true;
    this.wake?.();
  }

  async next(): Promise<string | undefined> {
    let shortDeadline: number | undefined;
    while (!this.signal.aborted) {
      const visible = visibleSpeechText(this.markdown, this.finished);
      const pending = visible.slice(this.offset);
      let windowEnd = Math.min(pending.length, this.maxChars);
      // 避免按字符限制截断 UTF-16 代理对。
      if (/[\uD800-\uDBFF]/u.test(pending.charAt(windowEnd - 1)))
        windowEnd -= 1;
      const ends = sentenceEnds(pending).filter((end) => end <= windowEnd);
      const first = this.offset === 0;
      const lastSentence = ends.at(-1);
      const target = first ? FIRST_CLAUSE_CHARS : FOLLOWUP_TARGET_CHARS;
      let end = first ? ends[0] : undefined;

      if (!end && this.finished && pending.length <= this.maxChars) {
        end = pending.length;
      } else if (!end && lastSentence && pending.trim().length >= target) {
        end = lastSentence;
      } else if (!end && pending.length >= target) {
        const clause = [
          ...pending.slice(0, windowEnd).matchAll(/[，、,:：]\s*/gu),
        ].at(-1);
        if (clause && clause.index >= Math.min(12, target - 1)) {
          end = clause.index + clause[0].length;
        }
      }

      if (!end && pending.length > this.maxChars) {
        const afterSpace = pending.lastIndexOf(" ", windowEnd - 1) + 1;
        end =
          lastSentence ?? (afterSpace > windowEnd / 2 ? afterSpace : windowEnd);
        if (!end) {
          // 极小的服务端字符上限无法容纳这个非 BMP 字符。
          this.offset += 2;
          continue;
        }
      }

      if (!end && lastSentence) {
        shortDeadline ??= performance.now() + SHORT_SENTENCE_WAIT_MS;
        if (performance.now() >= shortDeadline) end = lastSentence;
      }

      if (end) {
        this.offset += end;
        const text = sanitizeGeneratedText(
          pending.slice(0, end),
          visible,
        ).trim();
        if (/[\p{L}\p{N}]/u.test(text)) return text;
        continue;
      }
      if (this.finished) return;
      await this.waitForText(shortDeadline);
    }
  }

  private waitForText(deadline?: number) {
    return new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.signal.removeEventListener("abort", wake);
        this.wake = undefined;
        resolve();
      };
      const timer =
        deadline === undefined
          ? undefined
          : setTimeout(wake, Math.max(0, deadline - performance.now()));
      this.wake = wake;
      this.signal.addEventListener("abort", wake, { once: true });
    });
  }
}
