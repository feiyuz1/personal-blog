import type { MascotChatMessage } from "./types";

/**
 * 保守的 Token 估算：
 * - 非 ASCII 字符（中文、中文标点等）按 1 Token / 字符；
 * - ASCII 按 4 字符 / Token。
 *
 * 个人博客没有引入模型专属 Tokenizer，这个估算对中文输入偏保守，
 * 用于拒绝明显超过上下文预算的请求；真正的账单仍以 Provider 用量为准。
 */
export function estimateTokens(text: string): number {
  let units = 0;
  for (const char of text) {
    units += char.codePointAt(0)! > 0x7f ? 1 : 0.25;
  }
  return Math.ceil(units);
}

export function estimatePromptTokens(
  system: string,
  messages: MascotChatMessage[],
): number {
  return (
    estimateTokens(system) +
    messages.reduce(
      (total, message) => total + estimateTokens(message.content),
      0,
    )
  );
}
