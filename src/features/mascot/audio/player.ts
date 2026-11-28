import type { VoicePhase } from "../core/types";
import {
  MASCOT_INTERACTION_VOICE_IDS,
  mascotInteractionVoiceUrl,
  type MascotInteractionVoiceId,
} from "../core/interaction-voices";
import type { MascotLive2DAdapter } from "../live2d";
import { SpeechTextBuffer } from "./speech-text";

type AudioPlayerOptions = {
  adapter: MascotLive2DAdapter;
  maxSegmentChars: number;
  onPhaseChange: (phase: VoicePhase) => void;
  /** 音频结束后保留表情与口型的缓冲时长（毫秒），让收尾更自然；默认 0 即不缓冲。 */
  tailHoldMs?: number;
};

class MascotAudioPlayerError extends Error {}

type ReplySpeech = {
  append(delta: string): void;
  finish(): void;
  cancel(): void;
  done: Promise<void>;
};

async function getErrorMessage(response: Response) {
  const fallback = "语音暂时没有合成成功。";
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === "string" ? body.message : fallback;
  } catch {
    return fallback;
  }
}

function softenHardAudioTail(buffer: AudioBuffer) {
  const fadeSamples = Math.min(
    buffer.length,
    Math.round(buffer.sampleRate * 0.012),
  );
  if (fadeSamples < 2) return;

  const probeSamples = Math.min(
    buffer.length,
    Math.round(buffer.sampleRate * 0.01),
  );
  const channels = Array.from(
    { length: buffer.numberOfChannels },
    (_, channel) => buffer.getChannelData(channel),
  );
  const endsAudibly = channels.some((samples) => {
    let energy = 0;
    for (let i = samples.length - probeSamples; i < samples.length; i += 1) {
      energy += samples[i]! ** 2;
    }
    // 最后 10ms 高于约 -40 dBFS 才处理，保留自然衰减和弱尾音。
    return energy / probeSamples >= 0.01 ** 2;
  });
  if (!endsAudibly) return;

  const fadeStart = buffer.length - fadeSamples;
  for (const samples of channels) {
    for (let i = 0; i < fadeSamples; i += 1) {
      const gain = 1 - i / (fadeSamples - 1);
      samples[fadeStart + i] = samples[fadeStart + i]! * gain;
    }
  }
}

export class MascotAudioPlayer {
  private audio?: HTMLAudioElement;
  private audioContext?: AudioContext;
  private source?: MediaElementAudioSourceNode;
  private analyser?: AnalyserNode;
  private animationFrame?: number;
  private objectUrl?: string;
  private requestController?: AbortController;
  private cancelPlayback?: () => void;
  private readonly interactionRequests = new Map<
    MascotInteractionVoiceId,
    Promise<void>
  >();
  private readonly cachedInteractionVoices =
    new Set<MascotInteractionVoiceId>();
  private readonly interactionRequestController = new AbortController();
  private runId = 0;
  private reportingPhase = false;
  private smoothedMouth = 0;
  private tailHold?: { done: boolean; finish: () => void };

  constructor(private readonly options: AudioPlayerOptions) {}

  async unlock() {
    let context = this.audioContext;
    if (!context || context.state === "closed") {
      context = new AudioContext();
      this.audioContext = context;
    }

    if (context.state === "suspended") {
      await context.resume();
    }
    if (context.state !== "running") {
      throw new MascotAudioPlayerError(
        "浏览器尚未允许播放声音，请再次点击语音按钮。",
      );
    }

    const oscillator = context.createOscillator();
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    oscillator.connect(silentGain);
    silentGain.connect(context.destination);
    oscillator.onended = () => {
      oscillator.disconnect();
      silentGain.disconnect();
    };
    oscillator.start();
    oscillator.stop(context.currentTime + 0.01);
  }

  startReplySpeech(): ReplySpeech {
    this.stop();
    this.options.onPhaseChange("idle");
    const runId = this.runId;
    const controller = new AbortController();
    const { signal } = controller;
    this.requestController = controller;
    const text = new SpeechTextBuffer(
      Math.max(1, this.options.maxSegmentChars),
      signal,
    );

    // 调用方在发送消息的点击链路上创建会话，让解锁仍处在用户手势中。
    void this.unlock().catch(() => undefined);
    let onPlaybackError!: (error: unknown) => void;
    const interrupted = new Promise<void>((resolve, reject) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
      onPlaybackError = reject;
    });
    const done = Promise.race([
      this.playReply(text, controller, runId, onPlaybackError),
      interrupted,
    ])
      .catch((error: unknown) => {
        if (signal.aborted || runId !== this.runId) return;
        this.options.onPhaseChange("error");
        throw error instanceof MascotAudioPlayerError
          ? error
          : new MascotAudioPlayerError("语音暂时不可用，请稍后再试。");
      })
      .finally(() => {
        controller.abort();
        if (runId !== this.runId) return;
        this.requestController = undefined;
        this.reportingPhase = false;
        this.releasePlaybackResources();
        this.options.adapter.setMouthOpen(0);
        this.options.adapter.setLipSyncActive?.(false);
        this.options.adapter.setState?.("idle");
      });

    return {
      append: (delta) => text.append(delta),
      finish: () => text.finish(),
      cancel: () => {
        if (this.requestController === controller) this.stop();
      },
      done,
    };
  }

  private async playReply(
    text: SpeechTextBuffer,
    controller: AbortController,
    runId: number,
    onPlaybackError: (error: unknown) => void,
  ) {
    const { signal } = controller;
    let previous = Promise.resolve();
    let nextStartAt = 0;
    let useMediaElement = false;
    let started = false;

    for (
      let segment = await text.next();
      segment;
      segment = await text.next()
    ) {
      signal.throwIfAborted();
      if (!started) {
        started = true;
        this.reportingPhase = true;
        this.options.onPhaseChange("loading");
      }
      let audio: { bytes: ArrayBuffer; mime: string };
      try {
        audio = await this.readReplyAudio(segment, controller);
      } catch (error) {
        // 下一段额度不足或合成失败时，先让已经在播放的这一句自然读完。
        if (!signal.aborted) await previous;
        throw error;
      }
      const { bytes, mime } = audio;

      const context = useMediaElement ? undefined : this.audioContext;
      let buffer: AudioBuffer | undefined;
      if (context?.state === "running") {
        try {
          // 解码会转移 ArrayBuffer，保留原样本给 HTML 音频降级使用。
          buffer = await context.decodeAudioData(bytes.slice(0));
        } catch {
          useMediaElement = true;
        }
      }
      signal.throwIfAborted();

      let playing: Promise<void>;
      if (buffer && context) {
        // 只改短尾部的幅度，继续按原音频时长排下一段。
        softenHardAudioTail(buffer);
        const startAt = Math.max(context.currentTime, nextStartAt);
        playing = this.scheduleReplyAudio(context, buffer, startAt, signal);
        nextStartAt = startAt + buffer.duration;
      } else {
        useMediaElement = true;
        await previous;
        signal.throwIfAborted();
        playing = this.playAudioBlob(new Blob([bytes], { type: mime }), runId);
      }
      void playing.catch(onPlaybackError);
      // 预先把下一段排到同一时间轴，播完当前段再开始请求第三段。
      await previous;
      previous = playing;
    }

    await previous;
    signal.throwIfAborted();
    if (started) {
      await this.awaitTailHold();
      signal.throwIfAborted();
      this.options.onPhaseChange("idle");
    }
  }

  private scheduleReplyAudio(
    context: AudioContext,
    buffer: AudioBuffer,
    startAt: number,
    signal: AbortSignal,
  ) {
    if (!this.analyser) {
      this.analyser = this.createAnalyser(context);
      this.options.adapter.setLipSyncActive?.(true);
      this.options.adapter.setState?.("speaking");
      this.options.onPhaseChange("speaking");
      this.startLipSync();
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    return new Promise<void>((resolve, reject) => {
      const finish = () => {
        source.onended = null;
        signal.removeEventListener("abort", stop);
        source.disconnect();
        resolve();
      };
      const stop = () => {
        try {
          source.stop();
        } catch {
          // 音频上下文已释放时也要结束等待。
        } finally {
          finish();
        }
      };
      source.onended = finish;
      signal.addEventListener("abort", stop, { once: true });
      try {
        source.start(startAt);
      } catch (error) {
        source.onended = null;
        signal.removeEventListener("abort", stop);
        source.disconnect();
        reject(error);
      }
    });
  }

  async preloadInteractionVoices() {
    const queue = MASCOT_INTERACTION_VOICE_IDS.filter(
      (id) => !this.cachedInteractionVoices.has(id),
    );
    const worker = async () => {
      while (queue.length > 0) {
        const id = queue.shift();
        if (!id) return;
        await this.cacheInteractionVoice(id).catch(() => undefined);
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(3, queue.length) }, () => worker()),
    );
  }

  async speakInteraction(id: MascotInteractionVoiceId) {
    const interruptedReportedSpeech = this.reportingPhase;
    this.cancelCurrentPlayback(true);
    this.reportingPhase = false;
    if (interruptedReportedSpeech) this.options.onPhaseChange("idle");
    const runId = this.runId;

    try {
      const unlockPromise = this.unlock();
      await this.playAudioUrl(
        mascotInteractionVoiceUrl(id),
        runId,
        unlockPromise,
        true,
      );
    } catch (error) {
      if (runId !== this.runId || isAbortError(error)) return;
      throw error instanceof MascotAudioPlayerError
        ? error
        : new MascotAudioPlayerError("互动语音暂时不可用，请稍后再试。");
    } finally {
      if (runId === this.runId) {
        this.releasePlaybackResources();
        this.options.adapter.setMouthOpen(0);
        this.options.adapter.setLipSyncActive?.(false);
      }
    }
  }

  stop() {
    const wasReportingPhase = this.reportingPhase;
    this.cancelCurrentPlayback(false);
    this.reportingPhase = false;
    if (wasReportingPhase) this.options.onPhaseChange("idle");
  }

  private cancelCurrentPlayback(preserveExpression: boolean) {
    this.runId += 1;
    this.cancelTailHold();
    this.requestController?.abort();
    this.requestController = undefined;
    const cancelPlayback = this.cancelPlayback;
    this.cancelPlayback = undefined;
    cancelPlayback?.();
    this.releasePlaybackResources();
    this.options.adapter.setMouthOpen(0);
    this.options.adapter.setLipSyncActive?.(false);
    if (!preserveExpression) this.options.adapter.setState?.("idle");
  }

  dispose() {
    this.stop();
    this.interactionRequestController.abort();
    this.interactionRequests.clear();
    this.cachedInteractionVoices.clear();
    const context = this.audioContext;
    this.audioContext = undefined;
    if (context && context.state !== "closed") void context.close();
  }

  private async readReplyAudio(text: string, controller: AbortController) {
    const { signal } = controller;
    const response = await fetch("/api/mascot/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal,
    });
    if (!response.ok) {
      throw new MascotAudioPlayerError(await getErrorMessage(response));
    }
    if (!response.body) {
      throw new MascotAudioPlayerError("语音服务没有返回可播放的音频。");
    }
    signal.throwIfAborted();
    const bytes = await response.arrayBuffer();
    signal.throwIfAborted();
    if (!bytes.byteLength) {
      throw new MascotAudioPlayerError("语音服务返回了空音频。");
    }
    return {
      bytes,
      mime: response.headers.get("content-type") ?? "audio/mpeg",
    };
  }

  private async cacheInteractionVoice(id: MascotInteractionVoiceId) {
    if (this.cachedInteractionVoices.has(id)) return;
    const pending = this.interactionRequests.get(id);
    if (pending) return pending;

    const request = fetch(mascotInteractionVoiceUrl(id), {
      cache: "force-cache",
      signal: this.interactionRequestController.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new MascotAudioPlayerError(await getErrorMessage(response));
        }
        const contentType = response.headers.get("content-type") ?? "";
        const audio = await response.arrayBuffer();
        if (
          audio.byteLength === 0 ||
          audio.byteLength > 5_000_000 ||
          !contentType.toLowerCase().startsWith("audio/")
        ) {
          throw new MascotAudioPlayerError("互动语音缓存内容无效。");
        }
        this.cachedInteractionVoices.add(id);
      })
      .finally(() => {
        this.interactionRequests.delete(id);
      });

    this.interactionRequests.set(id, request);
    return request;
  }

  private async playAudioBlob(audioBlob: Blob, runId: number) {
    this.releasePlaybackResources();
    this.objectUrl = URL.createObjectURL(audioBlob);
    const audio = new Audio(this.objectUrl);
    await this.playAudioElement(audio, runId);
  }

  private async playAudioUrl(
    url: string,
    runId: number,
    unlockPromise: Promise<void>,
    holdTail = false,
  ) {
    this.releasePlaybackResources();
    const audio = new Audio(url);
    await this.playAudioElement(audio, runId, {
      unlockPromise,
      holdTail,
      reportPhase: false,
    });
  }

  private async playAudioElement(
    audio: HTMLAudioElement,
    runId: number,
    {
      unlockPromise = Promise.resolve(),
      holdTail = false,
      reportPhase = true,
    }: {
      unlockPromise?: Promise<void>;
      holdTail?: boolean;
      reportPhase?: boolean;
    } = {},
  ) {
    audio.preload = "auto";
    this.audio = audio;

    const analyserReady = this.prepareAnalyser(audio, runId);
    this.options.adapter.setLipSyncActive?.(true);
    if (reportPhase) {
      this.options.adapter.setState?.("speaking");
      this.options.onPhaseChange("speaking");
    }
    let cancelOwnPlayback: () => void = () => undefined;
    const completion = new Promise<Error | undefined>((resolve) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (this.cancelPlayback === cancel) {
          this.cancelPlayback = undefined;
        }
        resolve(error);
      };
      const cancel = () => finish();
      cancelOwnPlayback = cancel;
      this.cancelPlayback = cancel;
      audio.onended = () => finish();
      audio.onerror = () =>
        finish(new MascotAudioPlayerError("浏览器无法播放合成语音。"));
      void audio
        .play()
        .catch(() =>
          finish(
            new MascotAudioPlayerError(
              "浏览器阻止了语音播放，请点击语音按钮后重试。",
            ),
          ),
        );
    });

    try {
      await Promise.all([unlockPromise, analyserReady]);
    } catch (error) {
      cancelOwnPlayback();
      throw error;
    }
    if (runId !== this.runId) return;

    this.startLipSync();
    const playbackError = await completion;
    if (playbackError) throw playbackError;
    if (holdTail && runId === this.runId) {
      await this.awaitTailHold();
    }
  }

  private async prepareAnalyser(audio: HTMLAudioElement, runId: number) {
    let context = this.audioContext;
    let createdContext = false;
    try {
      if (!context || context.state === "closed") {
        context = new AudioContext();
        createdContext = true;
      }
      if (context.state === "suspended") {
        await context.resume();
      }
      if (
        context.state !== "running" ||
        runId !== this.runId ||
        this.audio !== audio
      ) {
        if (createdContext && context.state !== "closed") {
          void context.close();
        }
        return;
      }

      const source = context.createMediaElementSource(audio);
      const analyser = this.createAnalyser(context);
      source.connect(analyser);
      if (runId !== this.runId || this.audio !== audio) {
        source.disconnect();
        analyser.disconnect();
        if (createdContext) {
          void context.close();
        }
        return;
      }
      this.audioContext = context;
      this.source = source;
      this.analyser = analyser;
    } catch {
      // Web Audio 分析不可用时仍保留基础音频播放能力。
      if (runId === this.runId && this.audio === audio) {
        this.source = undefined;
        this.analyser = undefined;
      }
      if (createdContext && context && context.state !== "closed") {
        void context.close();
      }
    }
  }

  private createAnalyser(context: AudioContext) {
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.2;
    analyser.connect(context.destination);
    return analyser;
  }

  private startLipSync() {
    const analyser = this.analyser;
    if (!analyser) return;
    const samples = new Uint8Array(analyser.fftSize);
    this.smoothedMouth = 0;

    const update = () => {
      if (this.analyser !== analyser) return;
      if (this.audio?.paused) {
        this.animationFrame = requestAnimationFrame(update);
        return;
      }
      analyser.getByteTimeDomainData(samples);
      let squareSum = 0;
      for (const sample of samples) {
        const centered = (sample - 128) / 128;
        squareSum += centered * centered;
      }
      const rms = Math.sqrt(squareSum / samples.length);
      const normalized = Math.max(0, Math.min(1, (rms - 0.018) * 7.5));
      this.smoothedMouth = this.smoothedMouth * 0.65 + normalized * 0.35;
      this.options.adapter.setMouthOpen(this.smoothedMouth);
      this.animationFrame = requestAnimationFrame(update);
    };
    this.animationFrame = requestAnimationFrame(update);
  }

  private cancelTailHold() {
    const hold = this.tailHold;
    if (!hold || hold.done) return;
    hold.finish();
  }

  /**
   * 音频结束后保留表情一小段时间，并把口型从最后采样值平滑归零。
   * 这段缓冲不会重复播放音频，也可被下一次发声立即取消。
   */
  private async awaitTailHold() {
    const duration = this.options.tailHoldMs ?? 0;
    if (duration <= 0) return;
    if (this.animationFrame !== undefined) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = undefined;
    }
    const initialMouth = this.smoothedMouth;
    await new Promise<void>((resolve) => {
      const startedAt = performance.now();
      const hold = {
        done: false,
        timeoutId: undefined as ReturnType<typeof setTimeout> | undefined,
        finish: () => {
          if (hold.done) return;
          hold.done = true;
          if (hold.timeoutId !== undefined) clearTimeout(hold.timeoutId);
          if (this.animationFrame !== undefined) {
            cancelAnimationFrame(this.animationFrame);
            this.animationFrame = undefined;
          }
          this.smoothedMouth = 0;
          this.options.adapter.setMouthOpen(0);
          if (this.tailHold === hold) this.tailHold = undefined;
          resolve();
        },
      };
      this.tailHold = hold;
      const softenMouth = (now: number) => {
        if (hold.done) return;
        const progress = Math.min(1, (now - startedAt) / duration);
        this.smoothedMouth = initialMouth * (1 - progress);
        this.options.adapter.setMouthOpen(this.smoothedMouth);
        if (progress >= 1) {
          hold.finish();
          return;
        }
        this.animationFrame = requestAnimationFrame(softenMouth);
      };
      this.animationFrame = requestAnimationFrame(softenMouth);
      // 后台标签页可能暂停 RAF，用定时器保证缓冲一定能够结束。
      hold.timeoutId = setTimeout(hold.finish, duration);
    });
  }

  private releasePlaybackResources() {
    if (this.animationFrame !== undefined) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = undefined;
    }
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
      this.audio = undefined;
    }
    const cancelPlayback = this.cancelPlayback;
    this.cancelPlayback = undefined;
    cancelPlayback?.();
    this.source?.disconnect();
    this.analyser?.disconnect();
    this.source = undefined;
    this.analyser = undefined;
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = undefined;
    }
  }
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}
