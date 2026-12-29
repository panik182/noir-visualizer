# Noir Visualizer — desenvolvimento

Aplicativo desktop local (Windows) para gerar vídeos de visualizador de música
para YouTube. Fluxo: preset → mídia → ajustes → preview → exportação em MP4.

Electron 44 + Vite + React 19 + TypeScript, desenho em Canvas 2D, áudio e
exportação via FFmpeg.

O que dá para fazer: playlist emendada com crossfade (vídeos de 30 a 120 min),
visualizer em camadas (barra, ponto, anel, pétala, traço e onda), fundo em
imagem ou vídeo, textos com "tocando agora" (`{faixa}`, `{artista}`, `{tempo}`…)
e janela de tempo, barra de progresso, **vídeo com letra sincronizada** (cole e
marque no ritmo com Enter, importe .lrc/.srt/.ttml, ou **sincronize sozinho pela
voz** com o whisper.cpp local), **capítulos do YouTube** da playlist, partículas
(inclusive com imagem própria), acabamento com caleidoscópio, degradê de até 7
cores, fade do preto nas pontas, presets próprios, arrastar e soltar,
salvamento automático, desfazer/refazer, capa e tags lidas da faixa, quadro em
PNG para thumbnail e exportação em MP4 até 4K — 16:9, 9:16, 1:1 e 4:5, um vídeo
por faixa, sem áudio para Spotify Canvas, AAC a 320 kb/s e volume normalizado
a −14 LUFS.

## Comandos

```bash
npm install
npm run typecheck   # tsc sem emitir — a verificação mais rápida
npm run check       # verificações puras (letra, capítulos, migração) — sem tela
npm run dev         # abre o app em modo desenvolvimento
npm run bench       # desempenho + verificações de regressão (abre uma janela Electron)
npm run selfcheck -- caminho/para/faixa.mp3   # análise e exportação fora da interface
npm run release "notas da versão"             # gera o portátil em release/
```

## Requisitos de execução

- **FFmpeg**: vai dentro do app pronto, como executável separado (GPLv3, com a
  licença e os links do código-fonte em `vendor/ffmpeg/`). O binário não fica
  no git: antes do `npm run release`, ponha em `vendor/ffmpeg/ffmpeg.exe` o da
  build *essentials* 8.0.1 de
  [GyanD/codexffmpeg](https://github.com/GyanD/codexffmpeg/releases/tag/8.0.1).
  Em desenvolvimento o app usa o FFmpeg do PATH.
- **whisper.cpp** (opcional, só para sincronizar a letra pela voz): o usuário
  aponta o `whisper-cli` e um modelo `ggml-*.bin`. Para português, um modelo
  sem `.en` (ex.: `ggml-small.bin`, `ggml-large-v3-turbo.bin`).
- `npm run bench` e `npm run dev` precisam de tela (Electron com janela).
- `npm run release` gera executável Windows; em Linux precisa de wine.

## Estrutura

| pasta | conteúdo |
|---|---|
| `electron/` | processo principal: análise de áudio, exportação, protocolo `noir://`, mixer de playlist, proxy de vídeo, atualização |
| `src/` | renderer: desenho (`draw.ts`), análise em tempo de quadro (`analysis.ts`), partículas, acabamento, interface |
| `src/timeline.ts`, `src/lyrics.ts` | funções puras: onde cada faixa cai na mixagem, capítulos, texto dinâmico; verso visível, LRC e SRT |
| `src/bench.ts` | verificações de regressão, rodadas por `npm run bench` |
| `scripts/` | dev, bench, check (puro), selfcheck, release, ícone |

`npm run bench` usa mídia própria em duas verificações: aponte
`VITE_BENCH_AUDIO` e `VITE_BENCH_VIDEO` num `.env.development.local`, ou
elas são puladas (nunca em `.env.local`, que o build embute no app).
