<p align="center">
  <img src="docs/demo.gif" alt="Noir Visualizer: o anel de barras reage à batida em volta do logo, com o nome da faixa embaixo" width="800">
</p>

<h1 align="center">Noir Visualizer</h1>

<p align="center">
  <b>Vídeos de visualizador de música para o YouTube, feitos no seu computador.</b><br>
  Sua música, seu logo, sua letra — exportado em MP4 até 4K, de um short de 15 segundos a uma mixagem de duas horas.
</p>

<p align="center">
  <a href="https://github.com/panik182/noir-visualizer/releases/download/v1.20.0/Noir-Visualizer-1.20.0.zip"><b>⬇ Baixar a versão 1.20.0</b></a>
  &nbsp;·&nbsp; Windows 10/11 (64 bits) &nbsp;·&nbsp; portátil, sem instalar &nbsp;·&nbsp; 111 MB
</p>

---

## Por que o Noir

- **Tudo no seu computador.** Nada é enviado para servidor nenhum: a música, as imagens e o vídeo pronto não saem da máquina. Sem fila de renderização e sem marca d'água.
- **Feito para canais de música.** Junta várias faixas numa mixagem contínua com crossfade, mostra o nome da faixa que está tocando, gera os capítulos do YouTube e exporta um vídeo por faixa com o mesmo visual.
- **Vídeos longos de verdade.** Mixagens de 30 a 120 minutos são analisadas e exportadas em fluxo, sem carregar tudo na memória.
- **Vários formatos de uma vez.** Horizontal 16:9, vertical 9:16, quadrado 1:1 e retrato 4:5 — cada um com o seu visual e o seu trecho, do mesmo projeto.

## Galeria

Quadros exportados pelo próprio Noir, a partir dos presets que vêm com ele.

<table>
  <tr>
    <td><img src="docs/quadro-coroa.jpg" alt="Anel de barras vermelhas em volta do logo, partículas de brasa"></td>
    <td><img src="docs/quadro-letra.jpg" alt="Letra grande no centro com o karaokê varrendo o verso"></td>
  </tr>
  <tr>
    <td><img src="docs/quadro-petala.jpg" alt="Pétala rosa em neon, lisa, de quatro pontas"></td>
    <td><img src="docs/quadro-estrela.jpg" alt="Contorno em neon azul com raios de luz girando"></td>
  </tr>
  <tr>
    <td><img src="docs/quadro-onda.jpg" alt="Estilo Onda: a forma de onda em duas camadas de neon"></td>
    <td><img src="docs/quadro-caleido.jpg" alt="Caleidoscópio: fundo e barras espelhados em estrela, título legível por cima"></td>
  </tr>
</table>

<p align="center">
  <img src="docs/quadro-vertical.jpg" alt="Corte vertical 9:16 com letra e barra de progresso" width="270">
  &nbsp;&nbsp;
  <img src="docs/letra.gif" alt="Troca de verso com o karaokê varrendo a linha" width="560">
</p>

## O que ele faz

**Visual**
- Visualizer em camadas: barra, ponto, anel, pétala, traço e **onda**, em círculo ou em linha, com reflexões, neon, brilho, fogo e **cor que muda na batida**.
- Cada camada escuta uma faixa do espectro (grave, médio, agudo) e pode ter forma própria; a batida mexe tamanho, tremor, partículas e fundo juntos.
- Fundo em cor, degradê de até **7 cores**, imagem ou vídeo, com movimento de câmera e motion blur.
- Partículas: pontos, brasas, estrelas, notas, fumaça, riscos — ou **a sua própria imagem**.
- Acabamento: grão de filme, linhas de TV, aberração cromática, glitch, borrão radial, raios de luz, ondas, estouro na batida e **caleidoscópio**.
- **Barra de progresso** (barra, blocos ou anel em volta do logo), do vídeo inteiro ou da faixa tocando.

**Texto e letra**
- Textos que mudam sozinhos: `{faixa}`, `{artista}`, `{titulo}`, `{proxima}`, `{n}/{total}`, `{tempo}`, `{restante}` — o "tocando agora" de uma mixagem longa.
- Textos e imagens que aparecem só num trecho (o título nos primeiros 10 segundos, por exemplo), com fade.
- **Vídeo com letra**: cole a letra e marque cada verso apertando Enter no ritmo, ou importe `.lrc`, `.srt` e `.ttml` (Apple Music).
- **Sincronizar sozinho pela voz** com o [whisper.cpp](https://github.com/ggml-org/whisper.cpp) instalado no seu computador — a letra colada é alinhada às palavras cantadas. Opcional e 100% local.
- Entradas *Aparecer*, *Subir* e *Aproximar*, quebra de linha automática e **karaokê**. Exporta `.lrc` e legenda `.srt` para o YouTube.

**Playlist e YouTube**
- Várias faixas emendadas com crossfade, com nome, artista e capa lidos das tags do arquivo.
- **Capítulos do YouTube** prontos para colar na descrição; `.srt` e capítulos podem sair junto com o vídeo.
- Exporte o vídeo inteiro, só um trecho (shorts de 8, 15, 30, 60 s), **um vídeo por faixa** ou todos os formatos de uma vez.

**Exportação**
- MP4 H.264 em 720p, 1080p, 1440p ou 4K, a 24, 30 ou 60 fps.
- Codificação pela placa de vídeo (WebCodecs/NVENC) quando disponível.
- Áudio AAC até 320 kb/s, **volume normalizado a −14 LUFS** (o nível do YouTube e do Spotify) e fade do preto nas pontas.
- **Sem áudio** para Spotify Canvas, e **quadro em PNG** para thumbnail ou capa.

**No dia a dia**
- Presets prontos e **presets seus**, que guardam o visual inteiro — logo incluso.
- Desfazer e refazer, arrastar e soltar arquivos na janela, salvamento automático com recuperação.

## Por dentro

<p align="center"><img src="docs/tela-hero.png" alt="Tela inicial: passo a passo, presets e o preview com o visual pronto"></p>
<p align="center"><sub>Passo a passo à esquerda, presets prontos e o preview reagindo à música. A linha embaixo mostra a energia da mixagem, a troca de cada faixa e os versos da letra.</sub></p>

<p align="center"><img src="docs/tela-letra.png" alt="Painel de Letra com os versos sincronizados e o karaokê no preview"></p>
<p align="center"><sub>Letra: versos com tempo, sincronizar tocando ou pela voz, e o estilo de cada formato.</sub></p>

<table>
  <tr>
    <td width="62%"><img src="docs/tela-visualizer.png" alt="Painel do visualizer com as camadas do espectro"></td>
    <td width="38%"><img src="docs/tela-audio.png" alt="Painel de áudio com a playlist, o crossfade e os capítulos do YouTube"></td>
  </tr>
  <tr>
    <td><sub>Camadas do visualizer: cor, neon, cor na batida e a faixa do espectro de cada uma.</sub></td>
    <td><sub>Playlist com crossfade e os capítulos prontos para a descrição.</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td><img src="docs/tela-vertical.png" alt="Formato vertical com trecho próprio de 45 segundos e textos dinâmicos"></td>
    <td><img src="docs/tela-exportar.png" alt="Janela de exportação com a opção de um vídeo por faixa"></td>
  </tr>
  <tr>
    <td><sub>O mesmo projeto em 9:16, com trecho próprio para o short.</sub></td>
    <td><sub>Exportar: resolução, codificador, áudio, volume e um vídeo por faixa.</sub></td>
  </tr>
</table>

## Instalar

1. **[Baixe o zip](https://github.com/panik182/noir-visualizer/releases/download/v1.20.0/Noir-Visualizer-1.20.0.zip)** e extraia onde quiser.
2. Abra o `Noir-Visualizer-1.20.0-portable.exe`. Não instala nada no sistema.
3. Se o Windows mostrar *"O Windows protegeu o computador"*, clique em **Mais informações → Executar assim mesmo** — o executável ainda não tem assinatura digital.

O **FFmpeg já vem dentro**: não precisa instalar mais nada. A primeira abertura demora um pouco mais, enquanto o app se descompacta.

**Já usa uma versão anterior?** Troque o `.exe` antigo por este, ou atualize pelo próprio app: *Geral → Aplicativo → Escolher pasta…* (a pasta extraída, separada da do Noir atual) → *Verificar* → *Atualizar*. Projetos, presets e configurações continuam onde estão.

**Sincronizar a letra pela voz (opcional):** baixe o whisper.cpp em [github.com/ggml-org/whisper.cpp/releases](https://github.com/ggml-org/whisper.cpp/releases) e um modelo em [huggingface.co/ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp). Para português use um modelo sem `.en`, como `ggml-small.bin`. No Noir: *Letra → Sincronizar sozinho* e aponte os dois arquivos.

## Primeiro vídeo em 5 passos

1. **Geral** — escolha um preset.
2. **Áudio** — importe a faixa (ou várias, para uma mixagem) e, se quiser, corte o trecho.
3. **Fundo, Visualizer, Imagens, Texto** — troque o que quiser: logo no centro, `{titulo}` e `{artista}` embaixo.
4. **Letra** *(opcional)* — cole a letra e aperte **Enter** a cada verso enquanto a música toca.
5. **Exportar** — escolha resolução e áudio. Pronto.

### Atalhos

| Tecla | O que faz |
|---|---|
| Espaço | tocar / pausar |
| ← / → | voltar / avançar 2 s (com Shift, 10 s) |
| Ctrl+Z / Ctrl+Shift+Z (ou Ctrl+Y) | desfazer / refazer |
| Enter / Esc | ao sincronizar a letra: marca o verso / encerra o verso |

## Perguntas frequentes

<details><summary><b>Precisa de internet?</b></summary>
Não. O Noir funciona inteiro offline; nada é enviado para fora do computador.
</details>

<details><summary><b>Tem limite de duração ou marca d'água?</b></summary>
Não tem marca d'água. Foi feito para mixagens de 30 a 120 minutos; o limite prático é o espaço em disco e o tempo de exportação.
</details>

<details><summary><b>Quanto tempo demora para exportar?</b></summary>
Depende do computador, da resolução e dos efeitos ligados. A janela de exportação mostra os quadros por segundo e quanto falta. Com placa de vídeo compatível, use o codificador WebCodecs ou NVENC.
</details>

<details><summary><b>Que arquivos de áudio ele aceita?</b></summary>
MP3, WAV, FLAC, M4A, AAC, OGG e OPUS. Para letra: LRC, SRT, TTML e texto puro.
</details>

<details><summary><b>Onde ficam meus projetos e presets?</b></summary>
Os projetos são arquivos <code>.noir.json</code> salvos onde você escolher. Presets, configurações e o salvamento automático ficam em <code>%APPDATA%\Noir Visualizer</code>.
</details>

<details><summary><b>Funciona no Mac ou no Linux?</b></summary>
Por enquanto só no Windows 10/11 de 64 bits.
</details>

## Novidades da 1.20

- **FFmpeg incluído:** é só baixar e abrir.
- **Codificadores:** a lista mostra só os que funcionam no seu computador.

## Novidades da 1.19

- **Biblioteca Base:** 56 visuais novos prontos para usar e para servir de ponto de partida — anéis, pétalas, pontos, barras e formas em linha, de uma a sete camadas.
- **Espectro mais fiel ao som:** cada camada lê o espectro em 200 pontos antes de desenhar, então o bumbo aparece onde ele está e as formas ficam lisas sem perder os picos.
- **Camadas de trás de verdade:** em Sobrepor e Combinar, a **Separação das camadas** deixa cada camada de trás mais larga e mais suave que a da frente — sete camadas não são mais sete cópias da mesma curva.
- **Reflexões novas:** **Cruzada** (duas cópias giradas) e **3↻** (três braços girados) no círculo; na linha, **4×** desenha para cima e para baixo dos dois lados.
- **Forma invertida:** quieta, fica no círculo; na batida, o ponto mais forte fica na base e o resto se abre em volta.
- **Brilho e fogo:** o brilho interno acende só por dentro da forma, o brilho pode sair **na cor de cada camada**, e o fogo sai na cor da camada.
- **Pulso:** o anel cresce na batida e segura um pouco antes de voltar, em vez de só piscar.
- **Forma cheia:** opção **Centro vazado** ou cheio, com a imagem do centro sempre por cima.

Projetos de versões anteriores abrem como estavam.

## Novidades da 1.18

- **Letra sincronizada:** colar e marcar no ritmo, importar LRC/SRT/TTML, ou sincronizar sozinho pela voz (whisper.cpp local); karaokê, transições, exporta `.lrc` e `.srt`.
- **Para canais de mixagem:** capítulos do YouTube, texto "tocando agora", tags e capa lidas das faixas, um vídeo por faixa.
- **Visual:** estilo Onda, barra de progresso, caleidoscópio, degradê de até 7 cores, cor na batida, partícula com imagem, textos e imagens com tempo de entrada e saída.
- **Exportação:** volume a −14 LUFS, AAC 320 kb/s, fade do preto, formato 4:5, sem áudio (Spotify Canvas), quadro em PNG.
- **Uso:** presets próprios, desfazer/refazer, arrastar e soltar, salvamento automático com recuperação.
- **Espectro (1.18.2):** com reflexão Vertical, Cruzada, 3× ou 4× o desenho agora é simétrico de verdade (antes saía um pouco torto, mais visível com poucas pontas). Com poucas pontas, cada uma lê o pico do seu trecho — o bumbo não some mais entre as amostras. Novos controles: **Rotação**, **Sensibilidade** e **Suavidade na queda**.
- **Correções:** abrir um projeto com as mesmas faixas do anterior deixava a exportação desativada, e o caleidoscópio deixava cantos vazios e espelhava os textos (1.18.1); partículas agora têm o mesmo tamanho no preview e no arquivo exportado (1.17).

Código e compilação: [DESENVOLVIMENTO.md](DESENVOLVIMENTO.md).

---

<p align="center">
  <sub>
    Noir Visualizer · Craze — feito com Electron, React e Canvas 2D.<br>
    Inclui o <a href="https://ffmpeg.org">FFmpeg</a> 8.0.1, programa separado sob a <a href="vendor/ffmpeg/LICENSE.txt">GPLv3</a> (<a href="vendor/ffmpeg/LEIA-ME.txt">código-fonte e origem</a>). O whisper.cpp é opcional e não vem junto.<br>
    As imagens desta página foram geradas pelo próprio Noir, com música e fundo criados para a demonstração.
  </sub>
</p>
