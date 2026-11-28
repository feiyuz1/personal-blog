import assert from "node:assert/strict";

import { MascotAudioPlayer } from "../src/features/mascot/audio/player";
import { SpeechTextBuffer } from "../src/features/mascot/audio/speech-text";
import {
  MASCOT_INTERACTION_VOICE_IDS,
  mascotInteractionVoiceUrl,
} from "../src/features/mascot/core/interaction-voices";

class FakeAudio {
  static readonly instances: FakeAudio[] = [];

  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  paused = true;
  preload = "";
  playCalls = 0;

  constructor(readonly src: string) {
    FakeAudio.instances.push(this);
  }

  play() {
    this.paused = false;
    this.playCalls += 1;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  removeAttribute() {}
  load() {}
}

class FakeAudioContext {
  static readonly sources: FakeBufferSource[] = [];
  static rejectDecode = false;
  state: AudioContextState = "running";
  currentTime = 0;
  destination = {};

  async decodeAudioData(data: ArrayBuffer) {
    if (FakeAudioContext.rejectDecode) throw new Error("不支持解码");
    return new FakeDecodedAudio(new Uint8Array(data)[0]);
  }

  createBufferSource() {
    const source = new FakeBufferSource();
    FakeAudioContext.sources.push(source);
    return source;
  }

  createOscillator() {
    const oscillator = {
      onended: null as (() => void) | null,
      connect() {},
      disconnect() {},
      start() {},
      stop() {
        queueMicrotask(() => oscillator.onended?.());
      },
    };
    return oscillator;
  }

  createGain() {
    return {
      gain: { value: 0 },
      connect() {},
      disconnect() {},
    };
  }

  createMediaElementSource() {
    return { connect() {}, disconnect() {} };
  }

  createAnalyser() {
    return {
      fftSize: 512,
      smoothingTimeConstant: 0.2,
      connect() {},
      disconnect() {},
      getByteTimeDomainData(samples: Uint8Array) {
        samples.fill(128);
      },
    };
  }

  async resume() {
    this.state = "running";
  }

  async close() {
    this.state = "closed";
  }
}

class FakeDecodedAudio {
  readonly duration = 1;
  readonly sampleRate = 1_000;
  readonly length = 1_000;
  readonly numberOfChannels = 2;
  private readonly channels: Float32Array[];

  constructor(sequence?: number) {
    this.channels = [
      new Float32Array(this.length).fill(0.125),
      new Float32Array(this.length).fill(0.25),
    ];
    this.channels[0].fill(1 / 256, 980);
    if (sequence !== 1) this.channels[1].fill(1 / 256, 980);
  }

  getChannelData(channel: number) {
    return this.channels[channel];
  }
}

class FakeBufferSource {
  buffer?: FakeDecodedAudio;
  onended: (() => void) | null = null;
  startAt?: number;
  stopCalls = 0;

  connect() {}
  disconnect() {}
  start(when: number) {
    this.startAt = when;
  }
  stop() {
    this.stopCalls += 1;
  }
  end() {
    this.onended?.();
  }
}

Object.defineProperties(globalThis, {
  Audio: { configurable: true, value: FakeAudio },
  AudioContext: { configurable: true, value: FakeAudioContext },
  requestAnimationFrame: { configurable: true, value: () => 1 },
  cancelAnimationFrame: { configurable: true, value: () => undefined },
});
Object.defineProperties(URL, {
  createObjectURL: { configurable: true, value: () => "blob:mascot-test" },
  revokeObjectURL: { configurable: true, value: () => undefined },
});

async function until(condition: () => boolean, message: string) {
  const deadline = performance.now() + 1_500;
  while (performance.now() < deadline) {
    if (condition()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.fail(message);
}

async function checkSpeechText() {
  const collect = async (markdown: string) => {
    const buffer = new SpeechTextBuffer(120, new AbortController().signal);
    buffer.append(markdown);
    buffer.finish();
    const segments: string[] = [];
    for (let text = await buffer.next(); text; text = await buffer.next()) {
      segments.push(text);
    }
    return segments.join(" ");
  };

  assert.equal(
    await collect("用 a<b 判断大小。接着写测试。"),
    "用 a<b 判断大小。 接着写测试。",
    "小于号不能吞掉后续口播",
  );
  assert.equal(
    await collect("用 a <b 判断大小。再看 c>d。"),
    "用 a <b 判断大小。 再看 c>d。",
    "分散的不等号不能被当作一个 HTML 标签",
  );
  for (const fence of [
    "> ```js\n> console.log('不要读代码。');\n> ```",
    "- ```js\n  console.log('不要读代码。');\n  ```",
  ]) {
    assert.equal(
      await collect(fence + "\n再继续。"),
      "代码片段已省略。 再继续。",
    );
  }
  assert.equal(
    await collect("好的D明白。需要D确认。现在D开始。"),
    "好的明白。 需要确认。现在开始。",
    "已收到的上下文应能识别跨句异常字符",
  );
}

async function checkReplyPipeline() {
  const originalFetch = globalThis.fetch;
  const withResolvers = Object.getOwnPropertyDescriptor(
    Promise,
    "withResolvers",
  );
  const requests: { text: string; signal?: AbortSignal | null }[] = [];
  const phases: string[] = [];
  let nextFailure: Response | undefined;
  let holdNextRequest = false;
  let releaseLateRequest: (() => void) | undefined;
  globalThis.fetch = async (_input, init) => {
    const { text } = JSON.parse(String(init?.body)) as { text: string };
    requests.push({ text, signal: init?.signal });
    const sequence = requests.length;
    if (holdNextRequest) {
      holdNextRequest = false;
      await new Promise<void>((resolve) => {
        releaseLateRequest = resolve;
      });
    }
    const failure = nextFailure;
    nextFailure = undefined;
    return (
      failure ??
      new Response(new Uint8Array([sequence]), {
        headers: { "Content-Type": "audio/mpeg" },
      })
    );
  };
  const player = new MascotAudioPlayer({
    adapter: {
      dispose() {},
      setMouthOpen() {},
      getLipSyncParameterIds: () => [],
    },
    maxSegmentChars: 120,
    onPhaseChange: (phase) => phases.push(phase),
  });
  const sources = FakeAudioContext.sources;
  try {
    assert.equal(
      typeof player.startReplySpeech,
      "function",
      "聊天需要可以在回复结束前启动的语音会话",
    );
    // 项目支持的较旧 Safari 没有 Promise.withResolvers。
    Object.defineProperty(Promise, "withResolvers", {
      configurable: true,
      value: undefined,
    });
    const reply = player.startReplySpeech();
    reply.append("这是第一句");
    assert.equal(requests.length, 0);
    reply.append("。");
    await until(() => sources.length === 1, "首句未在文本结束前播放");
    const hardTail = sources[0]?.buffer?.getChannelData(1);
    assert.equal(hardTail?.[984], 0.25, "淡出之前的语音保持原样");
    assert.equal(hardTail?.[999], 0, "突然截止的音频应平滑降至零");
    assert.ok(
      hardTail![992] > 0 && hardTail![992] < 0.25,
      "淡出中间仍保留一部分尾音",
    );
    assert.equal(
      sources[0]?.buffer?.getChannelData(0)[999],
      0,
      "双声道分别处理，但需要同时完成淡出",
    );
    assert.deepEqual(
      requests.map(({ text }) => text),
      ["这是第一句。"],
    );

    const secondStart = "后续可以把短句合并。";
    const secondEnd =
      "这样可以避免每一小句都单独发起一个请求，也能为下一句留下充足而自然的衔接时间。";
    const second = secondStart + secondEnd;
    reply.append(secondStart);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(requests.length, 1, "后续短句应先给合并留一点时间");
    reply.append(secondEnd);
    await until(() => sources.length === 2, "下一段未在首段结束前准备完");
    const quietTail = sources[1]?.buffer?.getChannelData(1);
    assert.equal(quietTail?.[979], 0.25, "自然收声的尾字保持原样");
    assert.equal(quietTail?.[999], 1 / 256, "自然低电平尾部保持原样");
    assert.equal(sources[1]?.startAt, (sources[0]?.startAt ?? 0) + 1);
    assert.equal(phases.at(-1), "speaking", "预取不能覆盖正在播放的状态");
    const third =
      "最后再补一段相对完整的说明，确保文本快速到齐时，语音也只能始终提前准备下一段。";
    reply.append(third);
    reply.finish();
    assert.equal(requests.length, 2, "同时最多预取一段");
    sources[0]?.end();
    await until(() => requests.length === 3, "第三段未按顺序进入请求");
    sources[1]?.end();
    await until(() => sources.length === 3, "尾段未播放");
    sources[2]?.end();
    await reply.done;
    assert.deepEqual(
      requests.map(({ text }) => text),
      ["这是第一句。", second, third],
    );

    const markdown = player.startReplySpeech();
    markdown.append("读数是 3.");
    markdown.append("14，可以看[博客介绍");
    markdown.append("](https://example.com/");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(requests.length, 3, "小数和未闭合链接都不能触发朗读");
    markdown.append("docs)。\n```js\nconsole.log('私有代码。');");
    await until(() => sources.length === 4, "完整说明未进入语音");
    assert.equal(requests[3]?.text, "读数是 3.14，可以看博客介绍。");
    markdown.append("\n```\n最后一句没有标点");
    markdown.finish();
    await until(() => sources.length === 5, "无标点结尾未刷新");
    assert.equal(requests[4]?.text, "代码片段已省略。 最后一句没有标点");
    sources[3]?.end();
    sources[4]?.end();
    await markdown.done;

    const cancelled = player.startReplySpeech();
    cancelled.append("现在开始读。");
    await until(() => sources.length === 6, "取消场景首段未播放");
    holdNextRequest = true;
    cancelled.append(second);
    await until(() => Boolean(releaseLateRequest), "待取消的预取未开始");
    player.stop();
    assert.equal(sources[5]?.stopCalls, 1);
    assert.equal(requests.at(-1)?.signal?.aborted, true);
    releaseLateRequest?.();
    cancelled.append("停止后收到的内容。");
    cancelled.finish();
    await cancelled.done;
    assert.equal(sources.length, 6, "停止后晚到的音频不能播放");

    nextFailure = Response.json({ message: "额度用完" }, { status: 429 });
    const limited = player.startReplySpeech();
    limited.append("触发限额的第一段。");
    await assert.rejects(limited.done, /额度用完/);
    limited.append(second);
    limited.finish();
    assert.equal(requests.length, 8, "429 后不应继续合成");

    FakeAudioContext.rejectDecode = true;
    const beforeFallback = FakeAudio.instances.length;
    const fallback = player.startReplySpeech();
    fallback.append("浏览器回退播放。");
    fallback.finish();
    await until(
      () => FakeAudio.instances.length > beforeFallback,
      "解码失败未回退",
    );
    FakeAudio.instances[beforeFallback]?.onended?.();
    await fallback.done;
    assert.equal(FakeAudio.instances[beforeFallback]?.playCalls, 1);

    FakeAudioContext.rejectDecode = false;
    const beforeLimit = sources.length;
    const partial = player.startReplySpeech();
    const quotaError = assert.rejects(partial.done, /只够播一句/);
    partial.append("这句已经成功合成。");
    await until(() => sources.length > beforeLimit, "额度场景首段未开始");
    nextFailure = Response.json({ message: "只够播一句" }, { status: 429 });
    const previousRequestCount = requests.length;
    partial.append(second);
    partial.finish();
    await until(() => requests.length > previousRequestCount, "未触发预取限额");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(
      sources[beforeLimit]?.stopCalls,
      0,
      "预取限额不能掐断当下这句",
    );
    sources[beforeLimit]?.end();
    await quotaError;
    assert.equal(sources.length, beforeLimit + 1);
  } finally {
    if (withResolvers) {
      Object.defineProperty(Promise, "withResolvers", withResolvers);
    } else {
      Reflect.deleteProperty(Promise, "withResolvers");
    }
    player.dispose();
    globalThis.fetch = originalFetch;
    FakeAudioContext.rejectDecode = false;
  }
}

async function checkPlayer() {
  const originalFetch = globalThis.fetch;
  const cachedUrls: string[] = [];
  const mouthValues: number[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/interaction-voice/")) cachedUrls.push(url);
    return new Response(new Uint8Array([1]), {
      headers: { "Content-Type": "audio/mpeg" },
    });
  };
  const player = new MascotAudioPlayer({
    adapter: {
      dispose() {},
      setMouthOpen(value) {
        mouthValues.push(value);
      },
      setLipSyncActive() {},
      setState() {},
      getLipSyncParameterIds() {
        return [];
      },
    },
    maxSegmentChars: 300,
    tailHoldMs: 10,
    onPhaseChange() {},
  });

  try {
    await player.preloadInteractionVoices();
    await player.preloadInteractionVoices();
    assert.equal(cachedUrls.length, MASCOT_INTERACTION_VOICE_IDS.length);
    assert.equal(new Set(cachedUrls).size, MASCOT_INTERACTION_VOICE_IDS.length);

    const interactionStart = FakeAudio.instances.length;
    const firstPlayback = player.speakInteraction("happy-1");
    assert.equal(FakeAudio.instances.length, interactionStart + 1);
    assert.equal(FakeAudio.instances[interactionStart]?.playCalls, 1);
    assert.equal(
      FakeAudio.instances[interactionStart]?.src,
      mascotInteractionVoiceUrl("happy-1"),
    );

    const secondPlayback = player.speakInteraction("pout-2");
    assert.equal(FakeAudio.instances.length, interactionStart + 2);
    assert.equal(FakeAudio.instances[interactionStart]?.paused, true);
    assert.equal(FakeAudio.instances[interactionStart + 1]?.playCalls, 1);
    assert.equal(
      FakeAudio.instances[interactionStart + 1]?.src,
      mascotInteractionVoiceUrl("pout-2"),
    );

    FakeAudio.instances[interactionStart + 1]?.onended?.();
    await Promise.all([firstPlayback, secondPlayback]);
    assert.equal(mouthValues.at(-1), 0, "音频结束后口型必须平滑收拢到闭合状态");
  } finally {
    player.dispose();
    globalThis.fetch = originalFetch;
  }

  console.log(
    "互动语音回归通过：缓存不重复请求，连续点击最后一次优先，句尾口型可正常收拢。",
  );
  await checkSpeechText();
  await checkReplyPipeline();
  console.log("分句语音回归通过：提前开口、时间轴接播、有限预取、取消与降级。");
}

checkPlayer().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
