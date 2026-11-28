import type {
  MascotAudioResult,
  MascotTTSInput,
  MascotTTSProvider,
} from "./provider";

type OpenAICompatibleTTSConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  speed: number;
};

const COSYVOICE_PROMPT_SEPARATOR = "<|endofprompt|>";
const TERMINAL_PUNCTUATION = /[。.！？!?；;…，,、：:][”’"'）)】》」』]*$/u;

function prepareTTSProviderInput(text: string, responseFormat: "mp3" | "wav") {
  // 动态 MP3 只朗读正文，移除保留分隔符。固定 WAV 素材由生成脚本提供合成文本。
  const safeText = (
    responseFormat === "mp3"
      ? text.replaceAll(COSYVOICE_PROMPT_SEPARATOR, " ")
      : text
  ).trim();
  return TERMINAL_PUNCTUATION.test(safeText) ? safeText : `${safeText}。`;
}

export class OpenAICompatibleTTSProvider implements MascotTTSProvider {
  constructor(private readonly config: OpenAICompatibleTTSConfig) {}

  async synthesize({
    text,
    abortSignal,
    responseFormat = "mp3",
  }: MascotTTSInput): Promise<MascotAudioResult> {
    const response = await fetch(`${this.config.baseUrl}/audio/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.config.model,
        input: prepareTTSProviderInput(text, responseFormat),
        voice: this.config.voice,
        speed: this.config.speed,
        response_format: responseFormat,
        // 硅基流动当前在 stream=true 时可能返回 200 空响应；显式关闭后才会返回音频正文。
        // 下游仍直接转发 Response.body，避免服务端再次复制整段音频。
        stream: false,
      }),
      cache: "no-store",
      signal: AbortSignal.any([abortSignal, AbortSignal.timeout(45_000)]),
    });

    const contentType = response.headers.get("content-type") ?? "audio/mpeg";
    if (
      !response.ok ||
      !contentType.toLowerCase().startsWith("audio/") ||
      !response.body
    ) {
      throw new Error(`TTS provider request failed with ${response.status}`);
    }

    // 预读首块可以在返回 200 前识别空响应，同时仍保留后续字节的流式传输。
    const reader = response.body.getReader();
    const first = await reader.read();
    if (first.done || !first.value?.byteLength) {
      await reader.cancel().catch(() => undefined);
      throw new Error("TTS provider returned empty audio");
    }

    let firstPending = true;
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (firstPending) {
          firstPending = false;
          controller.enqueue(first.value);
          return;
        }
        try {
          const next = await reader.read();
          if (next.done) {
            controller.close();
          } else {
            controller.enqueue(next.value);
          }
        } catch (error) {
          controller.error(error);
        }
      },
      cancel: (reason) => reader.cancel(reason),
    });

    const declaredLength = Number.parseInt(
      response.headers.get("content-length") ?? "",
      10,
    );
    return {
      body,
      contentType,
      contentLength:
        Number.isFinite(declaredLength) && declaredLength > 0
          ? declaredLength
          : undefined,
    };
  }
}
