// biome-ignore-all lint/suspicious/noTemplateCurlyInString: snippets of the Ignis source, matched literally (not templates).
// English copy of the bundled Ignis dashboard (the "Ignis" page of the desktop app).
//
// The Ignis frontend comes from the Ignis repository at the revision pinned in ignis-source.mjs.
// It ships in Portuguese only and has no i18n layer, so the desktop build derives an English copy
// (index.en.html + app.en.js) by replacing exact snippets of that source. Each pair below is
// [Portuguese snippet, English snippet], applied in order to every occurrence. Longer snippets come
// before shorter ones that they contain.
//
// When the Ignis pin moves and a snippet no longer matches, the build warns and leaves that text in
// Portuguese, and test/ignis-english.test.ts fails, so this table is updated together with the pin.
// Text produced by the Ignis engine itself (warnings, progress, fit labels, catalog descriptions)
// is not part of the frontend and still arrives in Portuguese.

/** Replacements for app/ui/index.html, applied after the desktop overlays are inserted. */
export const HTML_REPLACEMENTS = [
  ['lang="pt-BR"', 'lang="en"'],
  ['<script src="app.js"></script>', '<script src="app.en.js"></script>'],
  ['aria-label="Seções"', 'aria-label="Sections"'],
  ["<span>Placa</span>", "<span>GPU</span>"],
  ["<span>Modelos</span>", "<span>Models</span>"],
  ["<span>Voz</span>", "<span>Voice</span>"],
  ["<span>Motor</span>", "<span>Engine</span>"],
  [">Iniciando…<", ">Starting…<"],
  ['title="Fechar aviso" aria-label="Fechar aviso"', 'title="Dismiss notice" aria-label="Dismiss notice"'],
  ["<h2>Vamos deixar o Ignis pronto</h2>", "<h2>Let's get Ignis ready</h2>"],
  [
    "<p>Três passos e você já pode conversar com um modelo rodando no seu computador.</p>",
    "<p>Three steps and you can chat with a model running on your computer.</p>",
  ],
  [">Ocultar</button>", ">Hide</button>"],
  // GPU
  ["<h1>Placa</h1>", "<h1>GPU</h1>"],
  [
    "<p>A sua placa de vídeo e o motor mais rápido para ela.</p>",
    "<p>Your graphics card and the fastest engine for it.</p>",
  ],
  ["<h2>Velocidade dos motores</h2>", "<h2>Engine speed</h2>"],
  [">Testar de novo</button>", ">Test again</button>"],
  ["<h2>Motores para este computador</h2>", "<h2>Engines for this computer</h2>"],
  // Models
  ["<h1>Modelos</h1>", "<h1>Models</h1>"],
  [
    "<p>Baixe modelos que cabem na sua placa. Tudo roda neste computador, sem internet depois de baixar.</p>",
    "<p>Download models that fit your GPU. Everything runs on this computer, with no internet needed after the download.</p>",
  ],
  ["<h2>Instalados</h2>", "<h2>Installed</h2>"],
  [">Memória da conversa</h2>", ">Conversation memory</h2>"],
  [">Fechar</button>", ">Close</button>"],
  [
    "Quanto texto o modelo lembra de uma vez. Placas mais fortes aguentam mais: arraste e veja quanto vai usar.",
    "How much text the model remembers at once. Stronger GPUs can hold more: drag to see how much it will use.",
  ],
  ['aria-label="Tamanho da memória da conversa"', 'aria-label="Conversation memory size"'],
  ['<span id="mem-leg-modelo">Modelo</span>', '<span id="mem-leg-modelo">Model</span>'],
  [
    '<span id="mem-leg-cache">Memória da conversa</span>',
    '<span id="mem-leg-cache">Conversation memory</span>',
  ],
  ['<span id="mem-leg-livre">Livre</span>', '<span id="mem-leg-livre">Free</span>'],
  [
    "<strong>Guardar em 8 bits</strong><small>Metade do espaço, respostas praticamente iguais.</small>",
    "<strong>Store in 8 bits</strong><small>Half the space, practically the same answers.</small>",
  ],
  [">Usar este tamanho</button>", ">Use this size</button>"],
  [">Automático</button>", ">Automatic</button>"],
  ["<h2>Baixando</h2>", "<h2>Downloading</h2>"],
  [">Para a sua placa</h2>", ">For your GPU</h2>"],
  ["<span>Só os que rodam bem</span>", "<span>Only ones that run well</span>"],
  ['aria-label="Tipo de modelo"', 'aria-label="Model type"'],
  [">Todos</button>", ">All</button>"],
  [">Conversa</button>", ">Chat</button>"],
  [">Código</button>", ">Code</button>"],
  [">Busca por significado</button>", ">Semantic search</button>"],
  [">Vê imagens</button>", ">Sees images</button>"],
  ["<h2>Qualquer modelo do Hugging Face</h2>", "<h2>Any model from Hugging Face</h2>"],
  [
    'placeholder="Ex.: qwen3 coder, gemma 3, llama 3.2"',
    'placeholder="E.g. qwen3 coder, gemma 3, llama 3.2"',
  ],
  [">Buscar</button>", ">Search</button>"],
  [
    "Mostra modelos no formato GGUF, que o motor do Ignis roda. Alguns pedem para aceitar termos de uso: conecte a sua conta em Motor.",
    "Shows models in the GGUF format, which the Ignis engine runs. Some ask you to accept terms of use: connect your account under Engine.",
  ],
  ["<span>Mais opções</span>", "<span>More options</span>"],
  [
    "<small>Usar modelos que já estão no computador ou um arquivo GGUF (opcional)</small>",
    "<small>Use models already on this computer or a GGUF file (optional)</small>",
  ],
  ["<h3>Já tem modelos no computador?</h3>", "<h3>Already have models on this computer?</h3>"],
  [
    "O Ignis procura os modelos que você já baixou com o Ollama, o Hugging Face ou o LM Studio, para usar sem baixar de novo. Nada é apagado de lá. (O Ignis não precisa desses programas.)",
    "Ignis looks for models you already downloaded with Ollama, Hugging Face or LM Studio, so you can use them without downloading again. Nothing is deleted there. (Ignis doesn't need those programs.)",
  ],
  [">Procurar modelos no computador</button>", ">Find models on this computer</button>"],
  ["<h3>Usar um arquivo GGUF</h3>", "<h3>Use a GGUF file</h3>"],
  ['placeholder="Caminho do arquivo .gguf"', 'placeholder="Path to the .gguf file"'],
  [">Adicionar</button>", ">Add</button>"],
  [">Abrir a pasta de modelos</button>", ">Open the models folder</button>"],
  // Voice
  ["<h1>Voz e transcrição</h1>", "<h1>Voice and transcription</h1>"],
  [
    "<p>Falar um texto (com uma voz clonada, se quiser) e transformar áudio em texto, tudo neste computador. Usa a placa de vídeo (AMD, NVIDIA ou Intel) e, se ela não der conta, o processador.</p>",
    "<p>Speak a text (with a cloned voice, if you like) and turn audio into text, all on this computer. It uses the graphics card (AMD, NVIDIA or Intel) and, if that isn't enough, the processor.</p>",
  ],
  ["<h2>Situação</h2>", "<h2>Status</h2>"],
  [">Preparar voz e transcrição</button>", ">Set up voice and transcription</button>"],
  ['<div class="vazio">Carregando…</div>', '<div class="vazio">Loading…</div>'],
  ["<h2>Ouvir</h2>", "<h2>Listen</h2>"],
  [">Descarregar da memória</button>", ">Unload from memory</button>"],
  [
    'value="Olá! Eu sou o Ignis. Esta é a minha voz, rodando aqui no seu computador."',
    'value="Hello! I\'m Ignis. This is my voice, running right here on your computer."',
  ],
  [
    'aria-label="Voz"><option value="">Voz padrão</option>',
    'aria-label="Voice"><option value="">Default voice</option>',
  ],
  [">Ouvir</button>", ">Listen</button>"],
  [
    "A primeira vez demora mais: o modelo de voz é carregado na memória.",
    "The first time takes longer: the voice model is loaded into memory.",
  ],
  ["<h2>Vozes clonadas</h2>", "<h2>Cloned voices</h2>"],
  [
    "<span>Clonar uma voz</span><small>Uma gravação curta em WAV (5 a 15 segundos) e o texto falado nela</small>",
    "<span>Clone a voice</span><small>A short WAV recording (5 to 15 seconds) and the text spoken in it</small>",
  ],
  ['placeholder="Nome da voz (ex.: minha-voz)"', 'placeholder="Voice name (e.g. my-voice)"'],
  ['placeholder="O que foi falado na gravação"', 'placeholder="What was said in the recording"'],
  [">Salvar voz</button>", ">Save voice</button>"],
  [
    "Clone só a sua voz ou a de quem deixou. A voz fica guardada só neste computador.",
    "Only clone your own voice or a voice you have permission to use. The voice is stored only on this computer.",
  ],
  ["<h2>Usar em outros programas</h2>", "<h2>Use in other programs</h2>"],
  // Engine
  ["<h1>Motor</h1>", "<h1>Engine</h1>"],
  [
    "<p>Como o Ignis roda os modelos e como ele se comporta no seu computador.</p>",
    "<p>How Ignis runs models and how it behaves on your computer.</p>",
  ],
  ["<h2>Motor em uso</h2>", "<h2>Engine in use</h2>"],
  ['role="radiogroup" aria-label="Motor"', 'role="radiogroup" aria-label="Engine"'],
  ["<h2>Comportamento</h2>", "<h2>Behavior</h2>"],
  [
    "<strong>Abrir com o computador</strong><small>O Ignis inicia escondido perto do relógio.</small>",
    "<strong>Start with the computer</strong><small>Ignis starts hidden near the clock.</small>",
  ],
  [
    "<strong>Liberar a placa quando parado</strong><small>Descarrega o modelo depois de um tempo sem uso, para jogos e outros programas.</small>",
    "<strong>Free the GPU when idle</strong><small>Unloads the model after a while without use, for games and other programs.</small>",
  ],
  [">Nunca</option>", ">Never</option>"],
  [">Depois de 1 hora</option>", ">After 1 hour</option>"],
  ['">Depois de ', '">After '],
  [
    "<strong>Botões da janela</strong><small>Minimizar, maximizar e fechar no jeito do seu sistema.</small>",
    "<strong>Window buttons</strong><small>Minimize, maximize and close the way your system does.</small>",
  ],
  [">Automático (segue o sistema)</option>", ">Automatic (follows the system)</option>"],
  [">Mac (bolinhas coloridas)</option>", ">Mac (colored dots)</option>"],
  [
    "<strong>Tamanho da memória da conversa</strong><small>Quanto texto o modelo lembra de uma vez. No automático, o Ignis usa o maior que cabe na placa e deixa memória livre para jogos e outros programas.</small>",
    "<strong>Conversation memory size</strong><small>How much text the model remembers at once. On automatic, Ignis uses the largest size that fits the GPU and leaves memory free for games and other programs.</small>",
  ],
  [">Automático (recomendado)</option>", ">Automatic (recommended)</option>"],
  [">2.048 tokens<", ">2,048 tokens<"],
  [">4.096 tokens<", ">4,096 tokens<"],
  [">8.192 tokens<", ">8,192 tokens<"],
  [">16.384 tokens<", ">16,384 tokens<"],
  [">32.768 tokens<", ">32,768 tokens<"],
  [
    "<strong>Memória da conversa em 8 bits</strong><small>Guarda a memória da conversa com metade do espaço: cabe quase o dobro de conversa na mesma placa, com respostas praticamente iguais. Se a placa não aceitar, o Ignis volta sozinho para 16 bits.</small>",
    "<strong>Conversation memory in 8 bits</strong><small>Stores the conversation memory in half the space: almost twice as much conversation fits on the same GPU, with practically the same answers. If the GPU doesn't support it, Ignis goes back to 16 bits on its own.</small>",
  ],
  [
    "<strong>Porta da API</strong><small>Usada pelos outros programas. Só funciona neste computador.</small>",
    "<strong>API port</strong><small>Used by other programs. Only works on this computer.</small>",
  ],
  ["<h2>Conta do Hugging Face</h2>", "<h2>Hugging Face account</h2>"],
  [
    "<strong>Não conectada</strong><small>Opcional. Só é preciso para modelos que pedem para aceitar termos de uso.</small>",
    "<strong>Not connected</strong><small>Optional. Only needed for models that ask you to accept terms of use.</small>",
  ],
  [
    'placeholder="Cole aqui o seu token (começa com hf_)"',
    'placeholder="Paste your token here (starts with hf_)"',
  ],
  [">Conectar</button>", ">Connect</button>"],
  ["<small>Crie um token de leitura em ", "<small>Create a read token at "],
  [
    ". Ele fica guardado só neste computador e só é enviado ao Hugging Face.</small>",
    ". It is stored only on this computer and only sent to Hugging Face.</small>",
  ],
  ["<h2>Atualizações</h2>", "<h2>Updates</h2>"],
  [">Procurar agora</button>", ">Check now</button>"],
  [
    "<strong>Nenhuma verificação ainda</strong><small>O aplicativo, o motor e o catálogo atualizam separados. Nada muda sem você aceitar.</small>",
    "<strong>No check yet</strong><small>The app, the engine and the catalog update separately. Nothing changes without your approval.</small>",
  ],
  [
    "<strong>Avisar quando sair versão nova</strong><small>Uma vez por dia o Ignis lê a lista pública de versões no GitHub e avisa com uma notificação. Nada sobre você é enviado e nada é instalado sem o seu clique.</small>",
    "<strong>Notify me about new versions</strong><small>Once a day Ignis reads the public list of releases on GitHub and shows a notification. Nothing about you is sent and nothing is installed without your click.</small>",
  ],
  [
    "<span>Avançado</span><small>Usar um llama-server seu</small>",
    "<span>Advanced</span><small>Use your own llama-server</small>",
  ],
  [
    "Se você compilou o llama.cpp do seu jeito, indique o executável. Ele entra no teste de velocidade junto com os motores do Ignis.",
    "If you built llama.cpp your own way, point to the executable. It joins the speed test alongside the Ignis engines.",
  ],
  ['placeholder="Caminho do llama-server"', 'placeholder="Path to llama-server"'],
  [">Salvar</button>", ">Save</button>"],
  ["<h2>Sobre</h2>", "<h2>About</h2>"],
  [
    "No GNOME, o ícone perto do relógio aparece com a extensão",
    "On GNOME, the icon near the clock appears with the",
  ],
  [">AppIndicator</button>.</p>", ">AppIndicator</button> extension.</p>"],
  // Status
  ["<p>O que o Ignis está fazendo agora.</p>", "<p>What Ignis is doing right now.</p>"],
  [
    "<p>No Valkode ou em qualquer programa compatível com a OpenAI, use este endereço (qualquer chave serve):</p>",
    "<p>In Valkode or any OpenAI-compatible program, use this address (any key works):</p>",
  ],
  [">Copiar endereço</button>", ">Copy address</button>"],
  [">Copiar</button>", ">Copy</button>"],
  ["<h2>Avisos</h2>", "<h2>Notices</h2>"],
  [
    "<span>Registro do motor</span><small>Últimas linhas, para diagnóstico</small>",
    "<span>Engine log</span><small>Last lines, for troubleshooting</small>",
  ],
  [">Abrir a pasta de registros</button>", ">Open the logs folder</button>"],
];

/** Replacements for app/ui/app.js. */
export const SCRIPT_REPLACEMENTS = [
  // Window buttons (only used by the standalone Ignis window)
  [
    '{ minimize: "Minimizar", maximize: "Maximizar", close: "Fechar (o Ignis continua perto do relógio)" }',
    '{ minimize: "Minimize", maximize: "Maximize", close: "Close (Ignis stays near the clock)" }',
  ],
  ['max ? "Restaurar" : "Maximizar"', 'max ? "Restore" : "Maximize"'],
  // Helpers and number format
  ['("Erro " + status)', '("Error " + status)'],
  ['n.toFixed(casas).replace(".", ",")', "n.toFixed(casas)"],
  ['virgula(n / 1e6) + " mi"', 'virgula(n / 1e6) + " M"'],
  ['virgula(n / 1e3) + " mil"', 'virgula(n / 1e3) + " K"'],
  ['"Copiado."', '"Copied."'],
  [
    '"Não consegui copiar. Selecione o texto e use Ctrl+C."',
    '"Couldn\'t copy. Select the text and press Ctrl+C."',
  ],
  ['"do catálogo do Ignis"', '"from the Ignis catalog"'],
  ['"hugging-face": "do Hugging Face"', '"hugging-face": "from Hugging Face"'],
  ['"lido da pasta do Ollama"', '"read from the Ollama folder"'],
  ['"copiado do Ollama"', '"copied from Ollama"'],
  ['"arquivo seu"', '"your own file"'],
  ["já estava no computador", "already on this computer"],
  [
    '{ conversa: "Conversa", codigo: "Código", embeddings: "Busca por significado", visao: "Vê imagens" }',
    '{ conversa: "Chat", codigo: "Code", embeddings: "Semantic search", visao: "Sees images" }',
  ],
  ['"Uso comercial: sim"', '"Commercial use: yes"'],
  ['"Uso comercial: não"', '"Commercial use: no"'],
  ['"Uso comercial: com condições"', '"Commercial use: with conditions"'],
  // Sidebar footer
  [
    '{ pronto: "Rodando", parado: "Pronto", carregando: "Carregando modelo", pausado: "Pausado", testando: "Testando motores", preparando: "Preparando" }',
    '{ pronto: "Running", parado: "Ready", carregando: "Loading model", pausado: "Paused", testando: "Testing engines", preparando: "Preparing" }',
  ],
  ['"API parada"', '"API stopped"'],
  ['"porta " + s.porta', '"port " + s.porta'],
  // First-run guide
  [
    '"Sem placa de vídeo: o Ignis vai usar o processador"',
    '"No graphics card: Ignis will use the processor"',
  ],
  [
    '"Baixa só o motor que serve para a sua placa e mede qual é o mais rápido."',
    '"Downloads only the engine that suits your GPU and measures which one is fastest."',
  ],
  ['"Trabalhando…"', '"Working…"'],
  [" O modelo para o teste (", " The test model ("],
  [") já está no computador (", ") is already on this computer ("],
  ["): não precisa baixar.", "): no download needed."],
  ['titulo: "Conhecer a sua placa"', 'titulo: "Get to know your GPU"'],
  ['titulo: "Preparar o motor"', 'titulo: "Set up the engine"'],
  [">Preparar o Ignis</button>", ">Set up Ignis</button>"],
  ['titulo: "Escolher um modelo"', 'titulo: "Choose a model"'],
  [
    '"Pronto. Você já pode usar o Ignis em outros programas."',
    '"Done. You can now use Ignis in other programs."',
  ],
  ['"Escolha um modelo que roda bem na sua placa."', '"Choose a model that runs well on your GPU."'],
  [">Ver modelos</button>", ">See models</button>"],
  // Memory bar
  ["${gbDeMb(sobra)} livres</span>", "${gbDeMb(sobra)} free</span>"],
  [
    'aria-label="Memória: ${gbDeMb(outros)} outros programas, ${gbDeMb(usadoModelo)} modelo, ${gbDeMb(sobra)} livre"',
    'aria-label="Memory: ${gbDeMb(outros)} other programs, ${gbDeMb(usadoModelo)} model, ${gbDeMb(sobra)} free"',
  ],
  ["</i>Outros programas ${", "</i>Other programs ${"],
  ["</i>Modelo do Ignis ${", "</i>Ignis model ${"],
  ["</i>Livre ${gbDeMb(sobra)}", "</i>Free ${gbDeMb(sobra)}"],
  // GPU
  ['"Nenhum agora" : "Nenhum instalado"', '"None right now" : "None installed"'],
  [">Próximo: ${", ">Next: ${"],
  ["<h2>Detectando a placa…</h2>", "<h2>Detecting the GPU…</h2>"],
  [
    "<h2>Sem placa de vídeo dedicada</h2><p>O Ignis usa o processador. Funciona em qualquer computador, só que mais devagar.</p>",
    "<h2>No dedicated graphics card</h2><p>Ignis uses the processor. It works on any computer, just slower.</p>",
  ],
  ['" de memória do computador"', '" of computer memory"'],
  ["<dt>Motor do Ignis em uso</dt>", "<dt>Ignis engine in use</dt>"],
  ["<dt>Sistema</dt>", "<dt>System</dt>"],
  ['"Placa integrada" : "Placa de vídeo dedicada"', '"Integrated GPU" : "Dedicated graphics card"'],
  ['|| "Outra"', '|| "Other"'],
  ['" de memória de vídeo"', '" of video memory"'],
  [">Detectar de novo</button>", ">Detect again</button>"],
  [">Copiar relatório</button>", ">Copy report</button>"],
  ["não funcionou", "didn't work"],
  ["<small>funcionou</small>", "<small>worked</small>"],
  ["<small>o mais rápido</small>", "<small>fastest</small>"],
  ["<small>tokens/s, lendo ${", "<small>tokens/s, reading ${"],
  [
    "<strong>O teste ainda não foi feito.</strong>Ele roda sozinho quando você prepara o Ignis.",
    "<strong>The test hasn't run yet.</strong>It runs on its own when you set up Ignis.",
  ],
  [
    "Velocidade escrevendo a resposta, em tokens por segundo (um token é mais ou menos ¾ de palavra). Testado em ",
    "Speed writing the answer, in tokens per second (a token is roughly ¾ of a word). Tested on ",
  ],
  ["` com ${t.modelo_nome}`", "` with ${t.modelo_nome}`"],
  [
    ', um modelo pequeno: para modelos maiores que cabem na placa, o Ignis usa a placa. Para medir com o seu modelo, use "Testar velocidade" em Modelos.',
    ', a small model: for larger models that fit on the GPU, Ignis uses the GPU. To measure with your model, use "Test speed" in Models.',
  ],
  ["A placa ou o driver mudou desde o último teste (", "The GPU or the driver changed since the last test ("],
  ["). Teste de novo para escolher o melhor motor.", "). Test again to pick the best engine."],
  ['ok">Instalado</span>', 'ok">Installed</span>'],
  [">Disponível (${", ">Available (${"],
  [">Indisponível</span>", ">Unavailable</span>"],
  [">Copiar</button>", ">Copy</button>"],
  ['<div class="vazio">Detectando…</div>', '<div class="vazio">Detecting…</div>'],
  // Models
  ["Cabe inteiro na placa: usa cerca de ", "Fits entirely on the GPU: uses about "],
  [")} de ${gbDeMb(rec.vram_livre_mb)} livres", ")} of ${gbDeMb(rec.vram_livre_mb)} free"],
  [
    '"Não cabe inteiro na placa: parte roda no processador (mais devagar)"',
    '"Doesn\'t fit entirely on the GPU: part runs on the processor (slower)"',
  ],
  ['"Roda só no processador (lento)"', '"Runs only on the processor (slow)"'],
  ["`Roda no processador: usa cerca de ${", "`Runs on the processor: uses about ${"],
  ['"Não cabe neste computador"', '"Doesn\'t fit on this computer"'],
  [">Carregado</span>", ">Loaded</span>"],
  [">Padrão</span>", ">Default</span>"],
  [">Visão/áudio</span>", ">Vision/audio</span>"],
  [">Arquivo sumiu</span>", ">File missing</span>"],
  ['<div class="sub">Velocidade neste modelo: ', '<div class="sub">Speed on this model: '],
  [">Descarregar</button>", ">Unload</button>"],
  [">Carregar</button>", ">Load</button>"],
  [
    'title="Mede todos os motores com este modelo. O mais rápido passa a ser usado para ele.">Testar velocidade</button>',
    'title="Measures every engine with this model. The fastest one is then used for it.">Test speed</button>',
  ],
  [">Usar como padrão</button>", ">Set as default</button>"],
  [
    'title="Escolher quanto texto o modelo lembra e ver quanto usa da placa">Memória da conversa</button>',
    'title="Choose how much text the model remembers and see how much of the GPU it uses">Conversation memory</button>',
  ],
  [">Remover</button>", ">Remove</button>"],
  [
    "<strong>Nenhum modelo ainda.</strong>Escolha um abaixo: os marcados em verde rodam bem na sua placa.",
    "<strong>No models yet.</strong>Pick one below: the ones marked in green run well on your GPU.",
  ],
  ["${tamanho(t.baixado)} de ${tamanho(t.total)}", "${tamanho(t.baixado)} of ${tamanho(t.total)}"],
  ['"Pausado. O que já foi baixado está guardado."', '"Paused. What was already downloaded is kept."'],
  ['esc(t.erro || "Erro")', 'esc(t.erro || "Error")'],
  [">Cancelar</button>", ">Cancel</button>"],
  ['"Tentar de novo" : "Retomar"', '"Try again" : "Resume"'],
  [">Apagar parte baixada</button>", ">Delete partial download</button>"],
  ['"Para a sua placa" : "Para este computador"', '"For your GPU" : "For this computer"'],
  ['"Retomar" : "Baixar"', '"Resume" : "Download"'],
  ['<span class="licenca">Licença: ', '<span class="licenca">License: '],
  [
    '<strong>Nenhum modelo deste tipo roda bem aqui.</strong>Desligue "Só os que rodam bem" para ver todos.',
    '<strong>No model of this type runs well here.</strong>Turn off "Only ones that run well" to see them all.',
  ],
  // Hugging Face
  ['"Escreva pelo menos 2 letras para buscar."', '"Type at least 2 letters to search."'],
  [">Pede aceite dos termos</span>", ">Requires accepting terms</span>"],
  [">Ver arquivos</button>", ">See files</button>"],
  [
    '<strong>Nada encontrado.</strong>Tente outro nome, por exemplo "qwen3" ou "gemma".',
    '<strong>Nothing found.</strong>Try another name, for example "qwen3" or "gemma".',
  ],
  ["Este modelo pede para aceitar os termos de uso.", "This model asks you to accept its terms of use."],
  [
    '"Aceite na página do modelo com a sua conta e depois baixe aqui."',
    '"Accept them on the model page with your account, then download here."',
  ],
  [
    '"Aceite na página do modelo e conecte a sua conta do Hugging Face em Motor."',
    '"Accept them on the model page and connect your Hugging Face account under Engine."',
  ],
  [">Abrir a página</button>", ">Open the page</button>"],
  [
    "<strong>Incluir visão/áudio</strong><small>Arquivo extra (",
    "<strong>Include vision/audio</strong><small>Extra file (",
  ],
  [
    ") para o modelo entender imagens ou som.</small>",
    ") so the model can understand images or sound.</small>",
  ],
  ['} versões${r.licenca ? ", licença " +', '} versions${r.licenca ? ", license " +'],
  [">Abrir no site</button>", ">Open on the site</button>"],
  ["` em ${f.partes.length} partes`", "` in ${f.partes.length} parts`"],
  ["${esc(f.rotulo)} (estimativa)", "${esc(f.rotulo)} (estimate)"],
  [">Ver se cabe</button>", ">Check if it fits</button>"],
  [">Baixar</button>", ">Download</button>"],
  [
    '<div class="vazio">Este repositório não tem arquivos GGUF.</div>',
    '<div class="vazio">This repository has no GGUF files.</div>',
  ],
  // Engine
  [
    '\'Automático <span class="etiqueta brasa">Recomendado</span>\', "Usa o mais rápido do teste e passa para o próximo sozinho se ele falhar."',
    '\'Automatic <span class="etiqueta brasa">Recommended</span>\', "Uses the fastest from the test and moves to the next one on its own if it fails."',
  ],
  ['|| "nenhum"', '|| "none"'],
  ["<small>Motor de IA local. Sem telemetria.</small>", "<small>Local AI engine. No telemetry.</small>"],
  ["<strong>Motor: llama.cpp ", "<strong>Engine: llama.cpp "],
  [
    "<small>Versão oficial, conferida por SHA-256 (licença MIT). Baixados: ${",
    "<small>Official release, verified by SHA-256 (MIT license). Downloaded: ${",
  ],
  [">atualizar agora</button>", ">update now</button>"],
  [">ver como instalar</button>", ">see how to install</button>"],
  ["`Motor llama.cpp ${", "`llama.cpp engine ${"],
  [">atualizar</button>", ">update</button>"],
  ["`Catálogo de modelos <button", "`Model catalog <button"],
  ["<strong>Atualização disponível</strong>", "<strong>Update available</strong>"],
  ["<strong>Tudo em dia</strong><small>Verificado em ${", "<strong>Up to date</strong><small>Checked on ${"],
  ["<strong>Instalado como: ${", "<strong>Installed as: ${"],
  [
    '"Atualiza com um clique; a versão nova entra quando você reiniciar o computador."',
    '"Updates with one click; the new version takes effect when you restart the computer."',
  ],
  [
    '"Atualiza com um clique: o Ignis baixa, confere, instala e abre de novo sozinho."',
    '"Updates with one click: Ignis downloads, verifies, installs and reopens on its own."',
  ],
  [
    '"Esta cópia não atualiza sozinha (rodando do código ou de um jeito desconhecido). Use a página oficial."',
    '"This copy doesn\'t update on its own (running from source or in an unknown way). Use the official page."',
  ],
  ["`Depois de ${min} min`", "`After ${min} min`"],
  ['"Conectada como " + esc(c.nome) : "Token salvo"', '"Connected as " + esc(c.nome) : "Token saved"'],
  [
    "<small>Usado só para baixar modelos que pedem aceite dos termos.</small>",
    "<small>Used only to download models that require accepting terms.</small>",
  ],
  [">Desconectar</button>", ">Disconnect</button>"],
  [
    "<strong>Não conectada</strong><small>Opcional. Só é preciso para modelos que pedem para aceitar termos de uso.</small>",
    "<strong>Not connected</strong><small>Optional. Only needed for models that ask you to accept terms of use.</small>",
  ],
  ['texto || "Salvo."', 'texto || "Saved."'],
  [
    '"O Ignis vai abrir com o computador." : "O Ignis não vai mais abrir com o computador."',
    '"Ignis will start with the computer." : "Ignis will no longer start with the computer."',
  ],
  [
    '"O Ignis vai avisar quando sair versão nova." : "O Ignis não vai mais procurar versão nova sozinho."',
    '"Ignis will notify you about new versions." : "Ignis will no longer check for new versions on its own."',
  ],
  ['"Botões da janela atualizados."', '"Window buttons updated."'],
  ['"Vale a partir do próximo carregamento do modelo."', '"Takes effect the next time the model loads."'],
  [
    '"Memória da conversa em 8 bits a partir do próximo carregamento." : "Memória da conversa em 16 bits a partir do próximo carregamento."',
    '"Conversation memory in 8 bits from the next load." : "Conversation memory in 16 bits from the next load."',
  ],
  ['"Use uma porta entre 1024 e 65535."', '"Use a port between 1024 and 65535."'],
  ["`A API agora atende na porta ${p}.`", "`The API now listens on port ${p}.`"],
  ['"llama-server salvo. Teste de novo para comparar."', '"llama-server saved. Test again to compare."'],
  ['"Cole o token do Hugging Face."', '"Paste the Hugging Face token."'],
  ['"Conta do Hugging Face conectada."', '"Hugging Face account connected."'],
  // Status
  ['"nome-do-modelo"', '"model-name"'],
  ["cliente = OpenAI(", "client = OpenAI("],
  ["r = cliente.chat", "r = client.chat"],
  ["Olá!", "Hello!"],
  ['"A API está parada"', '"The API is stopped"'],
  ['s.pausado ? "Pausado"', 's.pausado ? "Paused"'],
  ['"Rodando " + esc(', '"Running " + esc('],
  [
    '{ carregando: "Carregando modelo", testando: "Testando motores", preparando: "Preparando" }[s.fase] || "Pronto, sem modelo carregado"',
    '{ carregando: "Loading model", testando: "Testing engines", preparando: "Preparing" }[s.fase] || "Ready, no model loaded"',
  ],
  [
    '"Novos pedidos são recusados até você retomar. A placa está livre."',
    '"New requests are refused until you resume. The GPU is free."',
  ],
  ["`No motor ${esc(s.motor.nome)}, ", "`On the ${esc(s.motor.nome)} engine, "],
  [
    '"rodando no processador" : s.modelo.todas_na_placa ? "todo na placa" : s.modelo.camadas_na_placa + " camadas na placa"',
    '"running on the processor" : s.modelo.todas_na_placa ? "fully on the GPU" : s.modelo.camadas_na_placa + " layers on the GPU"',
  ],
  ["` (escolhido porque ${", "` (chosen because ${"],
  ["` Carregou em ${tps(", "` Loaded in ${tps("],
  ['"O modelo carrega sozinho no primeiro pedido."', '"The model loads on its own with the first request."'],
  ['rotuloTotal: "Memória de vídeo"', 'rotuloTotal: "Video memory"'],
  ['"Retomar" : "Pausar"', '"Resume" : "Pause"'],
  [">Descarregar modelo</button>", ">Unload model</button>"],
  [">Parar conversas</button>", ">Stop conversations</button>"],
  ["<dt>Escrevendo</dt>", "<dt>Writing</dt>"],
  ["<dt>Lendo</dt>", "<dt>Reading</dt>"],
  ["<dt>Memória da conversa</dt>", "<dt>Conversation memory</dt>"],
  ['", atenção rápida"', '", flash attention"'],
  ["<dt>Conversas agora</dt>", "<dt>Conversations now</dt>"],
  ['<div class="vazio">Nenhum aviso por enquanto.</div>', '<div class="vazio">No notices yet.</div>'],
  ['"Endereço copiado."', '"Address copied."'],
  ['"Exemplo copiado."', '"Example copied."'],
  ['"(nenhum motor rodando agora)"', '"(no engine running right now)"'],
  // Models already on the computer and GGUF files
  [
    '"Nenhum modelo novo encontrado nas pastas do Ollama, do Hugging Face e do LM Studio."',
    '"No new models found in the Ollama, Hugging Face and LM Studio folders."',
  ],
  [">Usar daqui</button>", ">Use from there</button>"],
  ['"Escreva o caminho do arquivo .gguf."', '"Type the path to the .gguf file."'],
  ['"Modelo adicionado."', '"Model added."'],
  // Actions
  [
    "`Baixando: ${NOME_FAMILIA[b.dataset.familia]}. Pode continuar usando o Ignis.`",
    "`Downloading: ${NOME_FAMILIA[b.dataset.familia]}. You can keep using Ignis.`",
  ],
  ['"Comando copiado."', '"Command copied."'],
  ['"Relatório copiado."', '"Report copied."'],
  ['"Este modelo não cabe inteiro na placa."', '"This model doesn\'t fit entirely on the GPU."'],
  ["Baixar mesmo assim?", "Download anyway?"],
  ['"Carregando o modelo…"', '"Loading the model…"'],
  [
    '`Tirar "${b.dataset.nome}" da lista? O arquivo original continua onde está.` : `Apagar "${b.dataset.nome}" do disco?`',
    '`Remove "${b.dataset.nome}" from the list? The original file stays where it is.` : `Delete "${b.dataset.nome}" from disk?`',
  ],
  [
    '"Testando os motores com este modelo… O resultado aparece aqui e nos avisos."',
    '"Testing the engines with this model… The result shows up here and in the notices."',
  ],
  [
    "`Instalar o Ignis ${v}? O sistema vai pedir a sua senha, e a versão nova entra quando você reiniciar o computador.`",
    "`Install Ignis ${v}? The system will ask for your password, and the new version takes effect when you restart the computer.`",
  ],
  [
    "`Atualizar para o Ignis ${v}? Ele baixa a versão nova, confere, fecha, instala e abre de novo sozinho. Se o sistema pedir, digite a sua senha.`",
    "`Update to Ignis ${v}? It downloads the new version, verifies it, closes, installs and reopens on its own. If the system asks, type your password.`",
  ],
  ['`Apagar a voz "${b.dataset.nome}"?`', '`Delete the voice "${b.dataset.nome}"?`'],
  ['"Voz apagada."', '"Voice deleted."'],
  [" (memória da conversa: ", " (conversation memory: "],
  ['"Download começou. Acompanhe em Baixando."', '"Download started. Follow it under Downloading."'],
  ['"Conta do Hugging Face desconectada."', '"Hugging Face account disconnected."'],
  // Conversation memory of one model
  ['"Cabe com folga"', '"Fits comfortably"'],
  ['"Cabe, mas sobra pouca memória"', '"Fits, but little memory is left"'],
  ['"Não cabe: o Ignis usa o maior que couber"', '"Doesn\'t fit: Ignis uses the largest that fits"'],
  ['"Memória da conversa: " + mem.nome', '"Conversation memory: " + mem.nome'],
  ['" (máximo do modelo)"', '" (model maximum)"'],
  ['"da placa" : "da memória RAM"', '"of the GPU" : "of RAM"'],
  ['"Modelo " + gbTexto(', '"Model " + gbTexto('],
  ['"Memória da conversa " + gbTexto(', '"Conversation memory " + gbTexto('],
  ['"Livre " + gbTexto(', '"Free " + gbTexto('],
  ["`Usa cerca de ${gbTexto(e.total_mb)} ${onde}`", "`Uses about ${gbTexto(e.total_mb)} ${onde}`"],
  [
    "` (de ${gbTexto(mem.memoria_total_mb)}; ${gbTexto(mem.memoria_livre_mb)} livres para o Ignis agora).`",
    "` (out of ${gbTexto(mem.memoria_total_mb)}; ${gbTexto(mem.memoria_livre_mb)} free for Ignis now).`",
  ],
  ["` Em 8 bits usaria ${", "` In 8 bits it would use ${"],
  [
    "`Automático (${tokensTexto(mem.automatico[cache])} nesta placa)`",
    "`Automatic (${tokensTexto(mem.automatico[cache])} on this GPU)`",
  ],
  ["`Carregado agora com ${", "`Loaded now with ${"],
  ['", atenção rápida ligada"', '", flash attention on"'],
  ["`Escolhido para este modelo: ${", "`Chosen for this model: ${"],
  ['"Este modelo usa o tamanho automático."', '"This model uses the automatic size."'],
  [
    '"Carregando o modelo com a nova memória da conversa…"',
    '"Loading the model with the new conversation memory…"',
  ],
  [
    "`Pronto: ${tokensTexto(r.contexto_carregado)} de memória da conversa, ",
    "`Done: ${tokensTexto(r.contexto_carregado)} of conversation memory, ",
  ],
  ['" Era o maior que cabia."', '" That was the largest that fit."'],
  ['" A placa não aceitou 8 bits."', '" The GPU didn\'t accept 8 bits."'],
  // New Ignis version banner
  ["<strong>Baixando o ${esc(tarefa.nome)}…</strong>", "<strong>Downloading ${esc(tarefa.nome)}…</strong>"],
  [
    "${tamanho(tarefa.baixado)} de ${tamanho(tarefa.total)}",
    "${tamanho(tarefa.baixado)} of ${tamanho(tarefa.total)}",
  ],
  [
    ". Depois de conferir, o Ignis fecha, instala e abre de novo.</small>",
    ". After verifying, Ignis closes, installs and reopens.</small>",
  ],
  [" disponível</strong><small>Você está na ", " available</strong><small>You're on "],
  ['"Instalar" : "Atualizar agora"', '"Install" : "Update now"'],
  [">Ver como instalar</button>", ">See how to install</button>"],
  // Voice and transcription
  [
    '{ voz: "Voz", transcricao: "Transcrição", "voz-comercial": "Voz comercial", imagem: "Imagem" }',
    '{ voz: "Voice", transcricao: "Transcription", "voz-comercial": "Commercial voice", imagem: "Image" }',
  ],
  [
    '"Fala um texto, com a voz padrão ou uma voz clonada"',
    '"Speaks a text, with the default voice or a cloned voice"',
  ],
  [
    '"Transforma áudio em texto (e traduz para inglês)"',
    '"Turns audio into text (and translates it to English)"',
  ],
  [
    "Fala em 23 idiomas e pode ir para produto pago (modelo",
    "Speaks 23 languages and can be used in paid products (model",
  ],
  [' na API)"', ' in the API)"'],
  [
    '"Cria imagens a partir de um texto (/v1/images/generations)"',
    '"Creates images from a text (/v1/images/generations)"',
  ],
  [
    '>Na memória: ${esc(x.rodando.backend === "cpu" ? "processador" : "placa (" + x.rodando.motor_nome + ")")}',
    '>In memory: ${esc(x.rodando.backend === "cpu" ? "processor" : "GPU (" + x.rodando.motor_nome + ")")}',
  ],
  [">Pronta</span>", ">Ready</span>"],
  [">Sem motor para esta plataforma</span>", ">No engine for this platform</span>"],
  [">Baixando…</span>", ">Downloading…</span>"],
  [">Preparar (${", ">Set up (${"],
  [">Falta baixar ${", ">Still to download: ${"],
  ["· licença ${", "· license ${"],
  ['" · uso comercial permitido"', '" · commercial use allowed"'],
  ['"Nenhum modelo serve neste computador"', '"No model works on this computer"'],
  ["Preparar voz e transcrição", "Set up voice and transcription"],
  ["A voz usa o OmniVoice, com licença ", "The voice uses OmniVoice, under the "],
  [
    ": pode usar à vontade para você, mas <strong>não para vender ou em produto pago</strong>. A transcrição (Whisper) tem licença MIT e pode ser usada em qualquer coisa.",
    " license: free for your own use, but <strong>not for selling or in paid products</strong>. Transcription (Whisper) has the MIT license and can be used for anything.",
  ],
  [">Voz padrão</option>", ">Default voice</option>"],
  [">Apagar</button>", ">Delete</button>"],
  [
    "<strong>Nenhuma voz clonada</strong>Sem voz clonada, o Ignis fala com a voz padrão do modelo.",
    "<strong>No cloned voices</strong>Without a cloned voice, Ignis speaks with the default voice of the model.",
  ],
  ["<small>Mesmo formato da OpenAI: ", "<small>Same format as OpenAI: "],
  ["</span> (falar), ", "</span> (speak), "],
  [
    '</span> e <span class="mono">/audio/translations</span> (transcrever) e ',
    '</span> and <span class="mono">/audio/translations</span> (transcribe) and ',
  ],
  ["</span> (vozes clonadas). Modelos: ", "</span> (cloned voices). Models: "],
  ["</span> (voz comercial) e ", "</span> (commercial voice) and "],
  ["</span>. Imagem: ", "</span>. Image: "],
  [
    "<small>Escolha o motor “Ignis” nas configurações do Azúria. Ele usa a placa por aqui, sem instalar nada a mais.</small>",
    "<small>Pick the “Ignis” engine in the Azúria settings. It uses the GPU through here, with nothing else to install.</small>",
  ],
  ["A voz usa o modelo OmniVoice, com licença ", "The voice uses the OmniVoice model, under the "],
  [
    ": uso pessoal à vontade, mas não para vender ou em produto pago.",
    " license: free for personal use, but not for selling or in paid products.",
  ],
  ["Baixar e preparar?", "Download and set up?"],
  [
    '"Baixando a voz e a transcrição. Pode continuar usando o Ignis."',
    '"Downloading voice and transcription. You can keep using Ignis."',
  ],
  ['"Escreva o que a voz deve falar."', '"Type what the voice should say."'],
  ['"Gerando a fala…"', '"Generating speech…"'],
  [
    "`Gerado em ${virgula(r.segundos)} s no motor ${r.motor}.`",
    "`Generated in ${virgula(r.segundos)} s on the ${r.motor} engine.`",
  ],
  [
    '"Preencha o nome, o texto falado e escolha a gravação (WAV)."',
    '"Fill in the name and the spoken text, and choose the recording (WAV)."',
  ],
  [
    '"A gravação passa de 20 MB. Use 5 a 15 segundos de fala."',
    '"The recording is over 20 MB. Use 5 to 15 seconds of speech."',
  ],
  ['`Voz "${nome}" salva. Escolha ela em Ouvir.`', '`Voice "${nome}" saved. Pick it under Listen.`'],
  // Refresh loop
  ['"Sem conexão com o núcleo"', '"No connection to the core"'],
  // Dates and numbers (last, after the snippets above that contain them)
  ['"pt-BR"', '"en-US"'],
];

function replaceAll(text, table, missing) {
  let out = text;
  for (const [from, to] of table) {
    if (!out.includes(from)) {
      missing.push(from);
      continue;
    }
    out = out.split(from).join(to);
  }
  return out;
}

/**
 * Builds the English copy of the Ignis dashboard from its Portuguese `index.html` (with the desktop
 * overlays already inserted) and `app.js`. `missing` lists snippets the source no longer contains.
 */
export function englishIgnisUi(html, script) {
  const missing = [];
  return {
    html: replaceAll(html, HTML_REPLACEMENTS, missing),
    script: replaceAll(script, SCRIPT_REPLACEMENTS, missing),
    missing,
  };
}
