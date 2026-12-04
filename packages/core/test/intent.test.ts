import { describe, expect, it } from "vitest";
import type { ChatMessage, Intent } from "../src/contracts/index.js";
import { HeuristicIntentClassifier } from "../src/intent/index.js";

const user = (content: ChatMessage["content"]): ChatMessage[] => [{ role: "user", content }];
const IMG = "data:image/png;base64,iVBORw0KGgo=";

/** Expected intent for EN and PT prompts (F1-07: at least 40, at least 90% right). */
const TABLE: [string, ChatMessage[], Intent][] = [
  // chat
  ["en small talk", user("Hi! How are you today?"), "chat"],
  ["pt small talk", user("Oi, tudo bem? Me conta uma curiosidade."), "chat"],
  ["en recipe", user("Give me a simple recipe for pancakes"), "chat"],
  ["pt viagem", user("Quais lugares visitar em Lisboa em três dias?"), "chat"],
  ["en email", user("Write a polite email asking my landlord to fix the heater"), "chat"],
  ["pt resumo", user("Resuma em poucas linhas a história do Brasil colonial"), "chat"],
  ["en translate", user("Translate 'good morning, friends' into Spanish"), "chat"],
  ["pt conselho", user("Como posso dormir melhor à noite?"), "chat"],
  // code
  ["en fence", user("Why does this fail?\n```ts\nconst x: number = 'a';\n```"), "code"],
  ["en python fn", user("Write a Python function that reverses a linked list"), "code"],
  ["pt bug", user("Tem um bug no meu código: o loop nunca termina"), "code"],
  ["pt refatorar", user("Refatore essa classe para usar injeção de dependência"), "code"],
  ["en sql", user("Write a SQL query that returns the top 5 customers by revenue"), "code"],
  ["en traceback", user("I get a Traceback with KeyError when parsing the dict"), "code"],
  ["pt api", user("Crie um endpoint de API em Node que retorna a lista de usuários"), "code"],
  ["en regex", user("What regex matches an email address?"), "code"],
  ["en react", user("My React component re-renders forever, how do I fix it?"), "code"],
  ["pt docker", user("Como faço um Dockerfile para uma app Next.js?"), "code"],
  ["en api returning image", user("Create an API endpoint that returns a resized image"), "code"],
  // reasoning
  ["en proof", user("Prove that the square root of 2 is irrational"), "reasoning"],
  ["pt passo a passo", user("Explique passo a passo como chegar ao resultado"), "reasoning"],
  ["en probability", user("What is the probability of rolling two sixes in a row?"), "reasoning"],
  ["pt equacao", user("Resolva a equação 3x + 7 = 22"), "reasoning"],
  ["en math expr", user("How much is 1234 * 5678?"), "reasoning"],
  ["pt enigma", user("Tenho um enigma de lógica com três portas, me ajude"), "reasoning"],
  ["en tradeoffs", user("Analyze the trade-offs between renting and buying a house"), "reasoning"],
  ["pt calcule", user("Calcule quanto rende 1000 reais a 1% ao mês em 2 anos"), "reasoning"],
  // long context
  [
    "en long doc",
    user(`Summarize this report:\n${"Lorem ipsum dolor sit amet. ".repeat(5000)}`),
    "long_context",
  ],
  // vision
  [
    "en describe photo",
    user([
      { type: "text", text: "What is in this picture?" },
      { type: "image", url: IMG },
    ]),
    "vision",
  ],
  [
    "pt ler imagem",
    user([
      { type: "text", text: "Leia o texto desta foto" },
      { type: "image", url: IMG },
    ]),
    "vision",
  ],
  // image generation
  ["en draw", user("Draw a cat wearing a space helmet"), "image"],
  ["pt gere imagem", user("Gere uma imagem de um pôr do sol na praia"), "image"],
  ["en logo", user("Create a minimalist logo for a coffee shop"), "image"],
  ["pt desenhe", user("Desenhe um dragão no estilo aquarela"), "image"],
  ["en picture", user("Make a picture of a futuristic city at night"), "image"],
  ["pt quero imagem", user("Quero uma imagem de capa para meu canal"), "image"],
  [
    "en edit photo",
    user([
      { type: "text", text: "Generate an image like this one but in winter" },
      { type: "image", url: IMG },
    ]),
    "image",
  ],
  // video
  ["en video", user("Generate a 10 second video of waves crashing"), "video"],
  ["pt video", user("Crie um vídeo curto de um carro voando"), "video"],
  ["en animate", user("Animate this logo spinning slowly"), "video"],
  ["pt animacao", user("Faça uma animação de um cachorro correndo"), "video"],
  // audio
  ["en music", user("Compose a calm piano song for studying"), "audio"],
  ["pt musica", user("Crie uma música de rock sobre café"), "audio"],
  ["pt narracao", user("Gere uma narração para este roteiro de vídeo institucional"), "audio"],
  ["en narrate", user("Narrate this paragraph with a warm voice"), "audio"],
  [
    "en transcribe",
    user([
      { type: "text", text: "Transcribe this" },
      { type: "audio", data: "AAAA", format: "wav" },
    ]),
    "audio",
  ],
  // 3d
  ["en 3d", user("Create a 3D model of a wooden chair"), "3d"],
  ["pt 3d", user("Gere um modelo 3D de uma espada medieval em glb"), "3d"],
  ["en low poly", user("Make a low poly tree for my game"), "3d"],
  ["pt malha", user("Modele uma malha 3d de um capacete"), "3d"],
];

describe("heuristic intent classifier", () => {
  const classifier = new HeuristicIntentClassifier();

  it("has at least 40 prompts in the table", () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(40);
  });

  it("gets at least 90% right", () => {
    const misses = TABLE.filter(([, messages, expected]) => classifier.classify(messages) !== expected).map(
      ([name, messages, expected]) => `${name}: expected ${expected}, got ${classifier.classify(messages)}`,
    );
    const accuracy = (TABLE.length - misses.length) / TABLE.length;
    expect(misses, misses.join("\n")).toHaveLength(0);
    expect(accuracy).toBeGreaterThanOrEqual(0.9);
  });

  it("only reads the last user message for the topic", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Write a Python script" },
      { role: "assistant", content: "Sure, here it is." },
      { role: "user", content: "Thanks! What a lovely day." },
    ];
    expect(classifier.classify(messages)).toBe("chat");
  });

  it("long-context threshold is configurable", () => {
    const small = new HeuristicIntentClassifier({ longContextChars: 10 });
    expect(small.classify(user("this is longer than ten characters"))).toBe("long_context");
  });
});
