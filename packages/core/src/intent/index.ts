import type { ChatMessage, ContentPart, Intent } from "../contracts/index.js";

/**
 * Decides what a request is about (docs/SPEC.md section 5, step 2). The Core ships a heuristic
 * classifier; this interface lets a lighter model running on Ignis replace it later.
 */
export interface IntentClassifier {
  classify(messages: readonly ChatMessage[]): Intent | Promise<Intent>;
}

export interface HeuristicClassifierOptions {
  /** Total characters of the conversation above which the request counts as long context. */
  longContextChars?: number;
}

/** About 30k tokens at ~4 characters per token. */
export const DEFAULT_LONG_CONTEXT_CHARS = 120_000;

/** Lowercases and strips accents so EN and PT keywords match the same way ("vídeo" -> "video"). */
function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

function partsOf(message: ChatMessage): ContentPart[] {
  if (typeof message.content === "string") return [{ type: "text", text: message.content }];
  return message.content ?? [];
}

function textOf(message: ChatMessage): string {
  return partsOf(message)
    .map((p) => (p.type === "text" ? p.text : ""))
    .join("\n");
}

const any = (words: readonly string[]): RegExp => new RegExp(`\\b(?:${words.join("|")})\\b`);

/**
 * Matches a verb followed by a noun at most `maxGap` words later ("gere uma imagem", "make a short
 * video"), so "create an API endpoint that returns an image" is not taken for an image request.
 */
const near = (verbs: readonly string[], nouns: readonly string[], maxGap = 3): RegExp =>
  new RegExp(
    `\\b(?:${verbs.join("|")})\\b(?:[^a-z0-9]+[a-z0-9#+-]+){0,${maxGap}}?[^a-z0-9]+(?:${nouns.join("|")})\\b`,
  );

// Verbs that ask for something to be generated (EN + PT, accents stripped).
const GENERATE_VERBS = [
  "generate",
  "create",
  "make",
  "render",
  "produce",
  "compose",
  "design",
  "gere",
  "gerar",
  "gera",
  "crie",
  "criar",
  "cria",
  "faca",
  "fazer",
  "faz",
  "produza",
  "produzir",
  "componha",
  "compor",
  "monte",
  "modele",
  "modelar",
  "quero",
  "want",
];

// Media nouns per kind. Order of checks below: 3d > video > audio > image.
const MEDIA_3D = ["3d", "glb", "gltf", "stl", "fbx", "mesh", "malha", "low[- ]poly", "voxel"];
const MEDIA_VIDEO = ["video", "videos", "clip", "clipe", "animation", "animacao", "trailer", "reel"];
const MEDIA_AUDIO = [
  "audio",
  "music",
  "musica",
  "song",
  "cancao",
  "jingle",
  "soundtrack",
  "trilha sonora",
  "voice ?over",
  "voiceover",
  "narration",
  "narracao",
  "locucao",
  "podcast",
  "sound effect",
  "efeito sonoro",
  "text to speech",
  "tts",
];
const MEDIA_IMAGE = [
  "image",
  "images",
  "imagem",
  "imagens",
  "picture",
  "photo",
  "foto",
  "illustration",
  "ilustracao",
  "logo",
  "logotipo",
  "icon",
  "icone",
  "wallpaper",
  "poster",
  "drawing",
  "desenho",
  "painting",
  "pintura",
  "portrait",
  "retrato",
  "sticker",
  "figurinha",
];
const GEN_3D = near(GENERATE_VERBS, MEDIA_3D);
const GEN_VIDEO = near(GENERATE_VERBS, MEDIA_VIDEO);
const GEN_AUDIO = near(GENERATE_VERBS, MEDIA_AUDIO);
const GEN_IMAGE = near(GENERATE_VERBS, MEDIA_IMAGE);

// Verbs that imply the media kind on their own.
const DRAW = any(["draw", "paint", "sketch", "desenhe", "desenhar", "pinte", "pintar"]);
const ANIMATE = any(["animate", "anime", "animar"]);
const SPEAK = any([
  "narrate",
  "narre",
  "narrar",
  "speak this",
  "read this aloud",
  "leia em voz alta",
  "dublar",
  "dublagem",
]);
const TRANSCRIBE = any(["transcribe", "transcription", "transcreva", "transcrever", "transcricao"]);

const CODE_FENCE = /```|~~~/;
const CODE_WORDS = any([
  "code",
  "codigo",
  "function",
  "funcao",
  "method",
  "metodo",
  "class",
  "classe",
  "bug",
  "debug",
  "depurar",
  "refactor",
  "refatore",
  "refatorar",
  "compile",
  "compilar",
  "compiler",
  "stack ?trace",
  "traceback",
  "exception",
  "excecao",
  "segfault",
  "null pointer",
  "typescript",
  "javascript",
  "python",
  "rust",
  "golang",
  "java",
  "kotlin",
  "swift",
  "c\\+\\+",
  "c#",
  "php",
  "ruby",
  "sql",
  "regex",
  "endpoint",
  "api",
  "json schema",
  "dockerfile",
  "docker",
  "kubernetes",
  "git",
  "commit",
  "pull request",
  "unit tests?",
  "testes? unitarios?",
  "script",
  "algorithm",
  "algoritmo",
  "html",
  "css",
  "react",
  "npm",
  "pnpm",
]);
const CODE_SYNTAX =
  /(?:=>|\(\)\s*[{;]|\bdef \w+\(|\bconst \w+ =|\bimport \w+|#include|<\/\w+>|\bSELECT\b.+\bFROM\b)/;

const REASONING_WORDS = any([
  "step by step",
  "passo a passo",
  "prove",
  "proof",
  "prove que",
  "demonstre",
  "demonstrar",
  "theorem",
  "teorema",
  "derive",
  "derivar",
  "deduce",
  "deduza",
  "calculate",
  "calcule",
  "calcular",
  "solve",
  "resolva",
  "resolver",
  "equation",
  "equacao",
  "integral",
  "derivative",
  "derivada",
  "probability",
  "probabilidade",
  "puzzle",
  "riddle",
  "enigma",
  "charada",
  "logic",
  "logica",
  "trade-?offs?",
  "pros and cons",
  "pros e contras",
  "think carefully",
  "pense com cuidado",
  "reason through",
  "raciocine",
  "analyze",
  "analyse",
  "analise",
  "estimate",
  "estime",
]);
const MATH_EXPR = /\d+\s*[-+*/^×÷]\s*\d+/;

/** Heuristic classifier over the last user message, its attachments and the conversation size. */
export class HeuristicIntentClassifier implements IntentClassifier {
  private readonly longContextChars: number;

  constructor(options: HeuristicClassifierOptions = {}) {
    this.longContextChars = options.longContextChars ?? DEFAULT_LONG_CONTEXT_CHARS;
  }

  classify(messages: readonly ChatMessage[]): Intent {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const parts = lastUser ? partsOf(lastUser) : [];
    const raw = lastUser ? textOf(lastUser) : "";
    const text = normalize(raw);

    const media = this.mediaIntent(text, parts);
    if (media) return media;

    if (parts.some((p) => p.type === "audio")) return "audio";
    if (parts.some((p) => p.type === "image" || p.type === "video")) return "vision";

    const totalChars = messages.reduce((sum, m) => sum + textOf(m).length, 0);
    if (totalChars > this.longContextChars) return "long_context";

    if (CODE_FENCE.test(raw) || CODE_SYNTAX.test(raw) || CODE_WORDS.test(text)) return "code";
    if (REASONING_WORDS.test(text) || MATH_EXPR.test(text)) return "reasoning";
    return "chat";
  }

  private mediaIntent(text: string, parts: readonly ContentPart[]): Intent | undefined {
    if (GEN_3D.test(text)) return "3d";
    if (ANIMATE.test(text) || GEN_VIDEO.test(text)) return "video";
    if (SPEAK.test(text) || GEN_AUDIO.test(text)) return "audio";
    if (TRANSCRIBE.test(text) && parts.some((p) => p.type === "audio")) return "audio";
    // An attached image plus "make an image" is an edit request: still image generation.
    if (DRAW.test(text) || GEN_IMAGE.test(text)) return "image";
    return undefined;
  }
}

export const defaultIntentClassifier: IntentClassifier = new HeuristicIntentClassifier();
