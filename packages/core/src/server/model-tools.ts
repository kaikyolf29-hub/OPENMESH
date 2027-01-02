/**
 * Lets the chat model in use call another model of this computer for what it cannot do itself: create
 * images and speak. OpenMesh adds the tools to the request, runs the calls and never shows them to the
 * client, so any app gets this without changes.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { t } from "@openmesh/i18n";
import type { Context } from "hono";
import type { AttemptRecord, ChatMessage, NormalizedChunk, ToolCall } from "../contracts/index.js";
import { ToolCallAccumulator } from "../providers/shared/openai-wire.js";
import { type RouteInput, type Router, type RouterEvent, totalUsage } from "../router/index.js";
import { readArtifact } from "./publication-jobs.js";
import { matches } from "./tool-contract.js";

export interface ModelTools {
  /** Reaches the embedded Ignis with its token. Use `patientFetch` underneath. */
  engine: typeof fetch;
  origin: string;
  /** Where the created files stay. */
  folder: string;
  /** Waits for the card when the request does not hold it yet. */
  acquire?(signal: AbortSignal | undefined): Promise<() => void>;
}

interface ToolScope extends ModelTools {
  /** Address the client used, for the links. */
  base: string;
  /** Whose conversation this is. Download offers of one key never count for another. */
  owner: string;
  /** Sent from this computer: may use every installed model and ask for a download. */
  local: boolean;
  /** Models the key of a remote client covers. */
  allowed(id: string): boolean;
  /** Only add the tools to requests that already have some: not every routed model accepts tools. */
  onlyWithTools?: boolean;
}

/** Only an in-process Request object can turn the tools on, like `verifiedRequests`. */
export const toolScopes = new WeakMap<Request, ToolScope>();

/**
 * `fetch` gives up when an answer takes more than 5 minutes to start. An image on a modest card, with the
 * model still on disk, can take longer.
 */
export const patientFetch: typeof fetch = (input, init) =>
  new Promise((resolve, reject) => {
    const req = request(
      new URL(input instanceof Request ? input.url : input),
      {
        method: init?.method ?? "GET",
        headers: Object.fromEntries(new Headers(init?.headers)),
        ...(init?.signal && { signal: init.signal }),
      },
      (res) =>
        resolve(
          new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
            status: res.statusCode ?? 502,
            headers: { "content-type": res.headers["content-type"] ?? "application/octet-stream" },
          }),
        ),
    );
    req.once("error", reject);
    req.end(init?.body as string | undefined);
  });

/** True when the client runs on this computer. A proxy here (Caddy, Tailscale) names the real client. */
export function isSameComputer(c: Context): boolean {
  const socket = (
    c.env as { incoming?: { socket?: { remoteAddress?: string; localAddress?: string } } } | undefined
  )?.incoming?.socket;
  return (
    !!socket?.remoteAddress &&
    socket.remoteAddress === socket.localAddress &&
    !c.req.header("x-forwarded-for") &&
    !c.req.header("forwarded")
  );
}

/** The address the client used, also behind an HTTPS proxy. */
export function clientOrigin(c: Context): string {
  const url = new URL(c.req.url);
  if (c.req.header("x-forwarded-proto") === "https") url.protocol = "https:";
  return url.origin;
}

// ---------------------------------------------------------------------------
// Tools the model sees
// ---------------------------------------------------------------------------

const continueAfter = {
  type: "boolean",
  description:
    "true only when you still have work to do with the file after it is created, such as saving it in the project. Otherwise leave it out.",
};
const TOOLS = [
  {
    name: "openmesh_create_image",
    description:
      "Creates an image with an image model of the user's computer and shows it to the user. Call it whenever the user asks for an image, drawing, photo, logo or illustration. Never write an image address yourself and never say you cannot create images.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          minLength: 1,
          maxLength: 4000,
          description: "What the image shows, in detailed English: subject, style, light, composition.",
        },
        shape: { type: "string", enum: ["square", "portrait", "landscape"] },
        continue_after: continueAfter,
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "openmesh_speak",
    description:
      "Turns text into spoken audio with a voice model of the user's computer and gives the user the audio file. Call it only when the user asks to hear something or wants an audio file.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", minLength: 1, maxLength: 4000, description: "The exact words to say." },
        language: { type: "string", maxLength: 40, description: "Language of the text, e.g. Portuguese." },
        continue_after: continueAfter,
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "openmesh_download_model",
    description:
      "Downloads the model that one of the openmesh tools said is missing. Call it only after the user answered yes to the download.",
    parameters: {
      type: "object",
      properties: { kind: { type: "string", enum: ["image", "speech"] } },
      required: ["kind"],
      additionalProperties: false,
    },
  },
];
const isOurs = (name: string) => TOOLS.some((tool) => tool.name === name);

/** Helper calls one request may chain before the model has to answer. */
const MAX_ROUNDS = 4;

// ---------------------------------------------------------------------------
// Ignis side
// ---------------------------------------------------------------------------

type Kind = "image" | "speech";
/** Ignis family names with the public model id of each, best first. The last one is offered for download. */
const FAMILIES: Record<Kind, [family: string, id: string][]> = {
  image: [["imagem", "z-image-turbo"]],
  // OmniVoice forbids commercial use, so the one offered is Chatterbox (MIT).
  speech: [
    ["voz", "omnivoice"],
    ["voz-comercial", "chatterbox"],
  ],
};
type Family = {
  preparado?: boolean;
  motores?: { id: string; backend: string; instalado: boolean; falhou: boolean }[];
  modelo?: { id: string; nome: string; licenca: string; uso_comercial: boolean } | null;
  modelo_em_uso?: { nome: string } | null;
  falta_baixar?: number;
};
type EngineState = {
  tarefas?: { id: string; estado: string; baixado: number; total?: number | null }[];
  modelos_carregados?: unknown[];
  vram?: { livre_mb?: number | null };
};
/** A voice model needs about 2 GB on the card. Below this, the idle chat model leaves first. */
const SPEECH_FREE_MB = 3000;
const ASK_FIRST =
  "Tell the user which model is missing, its size and its license, and ask if you may download it. Write in the language of the user's messages. Call openmesh_download_model only after they say yes.";

type Result = { ok: boolean; [field: string]: unknown };

async function engineJson(scope: ToolScope, signal: AbortSignal | undefined, path: string, body?: object) {
  const limit = AbortSignal.timeout(30_000);
  const response = await scope.engine(scope.origin + path, {
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
    ...(body && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) throw Error("engine");
  return response.json();
}

/**
 * Offers made, by conversation. OpenMesh itself refuses a download until the user has written something
 * after the offer: a model that skips the question cannot start gigabytes on its own.
 */
const offers = new Map<string, number>();
function conversation(scope: ToolScope, kind: Kind, messages: ChatMessage[]) {
  const users = messages.filter((m) => m.role === "user");
  const key = createHash("sha256")
    .update(JSON.stringify([scope.owner, kind, users[0]?.content ?? null]))
    .digest("hex");
  return { key, turns: users.length };
}

async function missing(scope: ToolScope, kind: Kind, messages: ChatMessage[], family: Family | undefined) {
  if (!scope.local)
    return {
      ok: false,
      reason: "not_available",
      next: "Tell the user that the owner of the OpenMesh computer has to install this model and allow it for this key.",
    };
  if (!family?.modelo || !family.motores?.length) return { ok: false, reason: "not_supported_here" };
  const state = (await engineJson(scope, undefined, "/motor/estado")) as EngineState;
  const ids = [family.modelo.id, ...family.motores.map((m) => m.id)];
  const task = state.tarefas?.find(
    (x) => x.estado === "andamento" && ids.some((id) => x.id.endsWith(`:${id}`)),
  );
  if (task)
    return {
      ok: false,
      reason: "still_downloading",
      percent: task.total ? Math.floor((task.baixado / task.total) * 100) : null,
      next: "Tell the user the download is not finished yet and to ask again later.",
    };
  const { key, turns } = conversation(scope, kind, messages);
  if (offers.size >= 1000) offers.clear();
  // The first offer counts: a model may try again right after the "yes", and that is not a new question.
  const answered = (offers.get(key) ?? turns) < turns;
  if (!answered) offers.set(key, turns);
  return {
    ok: false,
    reason: "not_installed",
    model: family.modelo.nome,
    download_gb: Number(((family.falta_baixar ?? 0) / 1e9).toFixed(1)),
    license: family.modelo.licenca,
    commercial_use: family.modelo.uso_comercial,
    next: answered
      ? `If the user has just agreed to this download, call openmesh_download_model now. Otherwise: ${ASK_FIRST}`
      : ASK_FIRST,
  };
}

async function save(scope: ToolScope, bytes: Uint8Array, extension: "png" | "wav") {
  const name = `${randomBytes(16).toString("hex")}.${extension}`;
  await mkdir(scope.folder, { recursive: true });
  await writeFile(join(scope.folder, name), bytes, { flag: "wx" });
  return `${scope.base}/v1/media/files/${name}`;
}

const SIZES = { portrait: [832, 1216], landscape: [1216, 832] } as const;

/** Runs one call. Yields what the user sees meanwhile and returns what the model reads. */
async function* run(
  call: ToolCall,
  scope: ToolScope,
  messages: ChatMessage[],
  signal: AbortSignal | undefined,
): AsyncGenerator<RouterEvent, Result> {
  const tool = TOOLS.find((x) => x.name === call.name);
  let args: { kind?: Kind; prompt?: string; shape?: string; text?: string; language?: string };
  try {
    args = JSON.parse(call.arguments);
  } catch {
    args = {};
  }
  if (!tool || !matches(args, tool.parameters)) return { ok: false, reason: "invalid_arguments" };
  const kind: Kind = args.kind ?? (args.prompt === undefined ? "speech" : "image");
  const plan = (await engineJson(scope, signal, "/motor/audio")) as Record<string, Family | undefined>;
  const families = FAMILIES[kind];
  const [offered] = families.at(-1) ?? [""];
  const ready = families.filter(([name]) => plan[name]?.preparado);

  if (tool.name === "openmesh_download_model") {
    if (ready.length) return { ok: true, status: "already_installed" };
    const { key, turns } = conversation(scope, kind, messages);
    const asked = offers.get(key);
    const result = await missing(scope, kind, messages, plan[offered]);
    if (result.reason !== "not_installed" || asked === undefined || turns <= asked) return result;
    offers.delete(key);
    await engineJson(scope, signal, "/motor/audio/preparar", { familias: [offered] });
    return {
      ok: true,
      status: "download_started",
      next: "Tell the user the download started, that OpenMesh Desktop shows the progress, and to ask again when it ends.",
    };
  }

  if (!ready.length) return missing(scope, kind, messages, plan[offered]);
  const usable = ready.filter(([, id]) => scope.local || scope.allowed(id));
  if (!usable.length)
    return {
      ok: false,
      reason: "not_allowed",
      next: "Tell the user that the key they use does not include this model. The owner of the OpenMesh computer can publish it under Connect.",
    };

  const family = plan[usable[0]?.[0] ?? ""];
  const model = family?.modelo_em_uso?.nome ?? usable[0]?.[1] ?? "";
  yield text(
    `*${t(kind === "image" ? "server.modelTools.creatingImage" : "server.modelTools.speaking", { model })}*\n\n`,
  );
  const release = yield* waiting(scope.acquire?.(signal) ?? Promise.resolve(() => {}));
  let swapped = kind === "image";
  try {
    if (kind === "speech") {
      const state = (await engineJson(scope, signal, "/motor/estado")) as EngineState;
      if (state.modelos_carregados?.length && (state.vram?.livre_mb ?? 0) < SPEECH_FREE_MB) {
        swapped = true;
        await engineJson(scope, signal, "/motor/modelos/descarregar", {});
      }
    }
    const limit = AbortSignal.timeout(30 * 60 * 1000);
    const post = (path: string, body: object) =>
      scope.engine(scope.origin + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    const draw = async () => {
      const size = SIZES[args.shape as keyof typeof SIZES];
      // Without a card, Ignis draws at half the side. An explicit size has to do the same.
      const scale = family?.motores?.some((m) => m.backend !== "cpu" && m.instalado && !m.falhou) ? 1 : 2;
      const response = await post("/v1/images/generations", {
        prompt: args.prompt,
        ...(size && { size: size.map((side) => side / scale).join("x") }),
      });
      const { data } = JSON.parse((await readArtifact(response)).toString()) as {
        data: { b64_json: string }[];
      };
      const bytes = Buffer.from(data[0]?.b64_json ?? "", "base64");
      if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw Error("bad_output");
      return bytes;
    };
    const speak = async () => {
      for (const [, id] of usable) {
        const bytes = await post("/v1/audio/speech", {
          model: id,
          input: args.text,
          response_format: "wav",
          ...(args.language && { language: args.language }),
        })
          .then((response) => readArtifact(response))
          .catch(() => undefined);
        signal?.throwIfAborted();
        if (bytes?.toString("ascii", 0, 4) === "RIFF") return bytes;
      }
      throw Error("bad_output");
    };
    const bytes = yield* waiting(kind === "image" ? draw() : speak());
    const url = await save(scope, bytes, kind === "image" ? "png" : "wav");
    yield text(
      kind === "image"
        ? `![${t("server.modelTools.image")}](${url})\n`
        : `[${t("server.modelTools.audio")}](${url})\n`,
    );
    return {
      ok: true,
      url,
      next: "The user already sees it, do not repeat the address. To save it somewhere, download that address with your own tools. It needs no key.",
    };
  } finally {
    // Ignis keeps these models open for minutes. The chat model needs that memory to come back.
    // shortcut: several images in one turn reopen the image model each time, share one opening if that gets common.
    if (swapped) await engineJson(scope, undefined, "/motor/audio/descarregar", {}).catch(() => {});
    release();
  }
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

const text = (value: string): RouterEvent => ({ type: "chunk", chunk: { type: "text", text: value } });

/** Waits for slow work with a sign of life every 15 s, so clients do not take the silence for a hang. */
async function* waiting<T>(work: Promise<T>): AsyncGenerator<RouterEvent, T> {
  const settled = work.then((value) => ({ value }));
  while (true) {
    const timer = new AbortController();
    const result = await Promise.race([
      settled,
      sleep(15_000, undefined, { signal: timer.signal }).catch(() => undefined),
    ]).finally(() => timer.abort());
    if (result) return result.value;
    yield { type: "chunk", chunk: { type: "reasoning", text: "." } };
  }
}

async function* withHeartbeat(source: AsyncGenerator<RouterEvent>): AsyncGenerator<RouterEvent> {
  try {
    while (true) {
      const next = yield* waiting(source.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await source.return(undefined);
  }
}

/** `router.route` with the OpenMesh tools on top when the request can have them. */
export function routeWithTools(
  router: Router,
  input: RouteInput,
  scope: ToolScope | undefined,
): AsyncGenerator<RouterEvent> {
  const { tools, toolChoice = "auto", responseFormat, maxTokens = Infinity } = input.request;
  if (
    !scope ||
    // Too short for a call: this is how apps ask for a conversation title.
    maxTokens < 300 ||
    toolChoice !== "auto" ||
    (responseFormat && responseFormat.type !== "text") ||
    (scope.onlyWithTools && !tools?.length) ||
    tools?.some((tool) => isOurs(tool.name))
  )
    return router.route(input);
  return loop(router, input, scope);
}

async function* loop(router: Router, input: RouteInput, scope: ToolScope): AsyncGenerator<RouterEvent> {
  const messages = [...input.request.messages];
  const attempts: AttemptRecord[] = [];
  for (let round = 0; ; round++) {
    const routed = router.route({
      ...input,
      request: {
        ...input.request,
        messages: [...messages],
        tools: [...(input.request.tools ?? []), ...TOOLS],
        ...(round === MAX_ROUNDS && { toolChoice: "none" as const }),
      },
    });
    const calls = new ToolCallAccumulator();
    const held: Extract<NormalizedChunk, { type: "tool_call" }>[] = [];
    let said = "";
    let reasoning = "";
    let usage: RouterEvent | undefined;
    let done: Extract<NormalizedChunk, { type: "done" }> | undefined;
    let end: Extract<RouterEvent, { type: "end" }> | undefined;
    for await (const event of round ? withHeartbeat(routed) : routed) {
      if (event.type === "start" && round) continue;
      if (event.type === "end") {
        end = event;
        continue;
      }
      if (event.type === "chunk") {
        const { chunk } = event;
        if (chunk.type === "tool_call") {
          calls.push(chunk);
          held.push(chunk);
          continue;
        }
        if (chunk.type === "usage") {
          usage = event;
          continue;
        }
        if (chunk.type === "done") {
          done = chunk;
          continue;
        }
        if (chunk.type === "text") said += chunk.text;
        if (chunk.type === "reasoning") reasoning += chunk.text;
      }
      yield event;
    }
    attempts.push(...(end?.record.attempts ?? []));
    const finish = function* (chunk: typeof done): Generator<RouterEvent> {
      if (usage) yield usage;
      if (chunk) yield { type: "chunk", chunk };
      const total = totalUsage(attempts);
      if (end) yield { type: "end", record: { ...end.record, attempts, ...(total && { usage: total }) } };
    };

    const mine = calls.list().filter((call) => isOurs(call.name));
    // The client runs its own calls and answers them in the next request, where ours would have no place.
    // So ours wait: the model asks again once it has those results.
    const mixed = calls.list().length > mine.length;
    const cut = done?.finishReason === "length" || done?.finishReason === "content_filter";
    if (!mine.length || mixed || cut) {
      const names = new Map(held.filter((c) => c.name).map((c) => [c.index, c.name as string]));
      for (const chunk of held) if (!isOurs(names.get(chunk.index) ?? "")) yield { type: "chunk", chunk };
      yield* finish(done);
      return;
    }

    if (said && !said.endsWith("\n")) yield text("\n\n");
    const replies: ChatMessage[] = [];
    let finished = true;
    for (const [i, call] of mine.entries()) {
      call.id ||= `openmesh_${round}_${i}`;
      let result: Result;
      try {
        result = yield* run(call, scope, messages, input.signal);
      } catch (error) {
        if (input.signal?.aborted) throw error;
        result = {
          ok: false,
          reason: "failed",
          next: "Tell the user it did not work and that they can try again.",
        };
      }
      finished &&=
        result.ok && result.url !== undefined && !/"continue_after"\s*:\s*true/.test(call.arguments);
      replies.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(result) });
    }
    // The file is the answer. Opening a big chat model again just to say so takes minutes on a small card.
    if (finished) {
      yield* finish({ type: "done", finishReason: "stop" });
      return;
    }
    messages.push(
      { role: "assistant", content: said || null, toolCalls: mine, ...(reasoning && { reasoning }) },
      ...replies,
    );
  }
}

// ---------------------------------------------------------------------------
// Created files
// ---------------------------------------------------------------------------

/**
 * Serves a created file. Its random name is the permission: chat screens load images by plain address,
 * without the key.
 */
export async function createdFile(folder: string, name: string): Promise<Response | undefined> {
  const type = /^[a-f0-9]{32}\.(png|wav)$/.exec(name)?.[1];
  if (!type) return;
  const bytes = await readFile(join(folder, name)).catch(() => undefined);
  return (
    bytes &&
    new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": type === "png" ? "image/png" : "audio/wav",
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    })
  );
}
