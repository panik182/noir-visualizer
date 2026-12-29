// Checks for the parts that are pure functions of data and time: the playlist
// timeline (chapters, "now playing" text), timed lyrics and the spectrum reading. They need no
// window, no canvas and no ffmpeg, so this runs anywhere Node does.
//   npm run check
import assert from 'node:assert/strict';
import {
  appearAlpha,
  chapterText,
  chapters,
  clockText,
  fadeLevel,
  fillTokens,
  progressAt,
  splitName,
  trackAt,
  trackSpans,
} from '../src/timeline.ts';
import { Smoother } from '../src/analysis.ts';
import { mixColor } from '../src/color.ts';
import {
  applyLook,
  emptyProject,
  lookOf,
  makeScene,
  makeVizLayer,
  migrateProject,
} from '../src/types.ts';
import {
  LYRIC_HOLD,
  alignLyrics,
  linesFromWords,
  currentLyric,
  lyricClock,
  makeLine,
  parseClock,
  parseLyrics,
  shiftLines,
  toLrc,
  toSrt,
  visibleLyrics,
} from '../src/lyrics.ts';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    console.log(`FALHOU ${name}\n      ${e.message.split('\n').join('\n      ')}`);
    process.exitCode = 1;
  }
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

/* ----------------------------------------------------------------- linha */

const playlist = [
  { name: 'Primeira.mp3', duration: 100 },
  { name: 'Segunda.flac', duration: 100 },
  { name: 'Terceira', duration: 100 },
];

check('faixas: crossfade põe a troca no meio da sobreposição', () => {
  const spans = trackSpans(playlist, 4);
  assert.deepEqual(
    spans.map(s => [s.name, s.start, s.end]),
    [
      ['Primeira', 0, 98],
      ['Segunda', 98, 194],
      ['Terceira', 194, 292],
    ],
  );
});

check('faixas: sem crossfade é a soma simples', () => {
  const spans = trackSpans(playlist, 0);
  assert.deepEqual(spans.map(s => s.start), [0, 100, 200]);
  assert.equal(spans[2].end, 300);
});

check('faixas: duração desconhecida não chuta', () => {
  assert.equal(trackSpans([{ name: 'a', duration: 0 }, { name: 'b', duration: 10 }], 4), null);
});

check('faixas: uma só ignora o crossfade', () => {
  const spans = trackSpans([{ name: 'a.mp3', duration: 50 }], 4);
  assert.deepEqual(spans.map(s => [s.start, s.end]), [[0, 50]]);
});

check('faixa tocando em cada instante', () => {
  const spans = trackSpans(playlist, 4);
  assert.equal(trackAt(spans, 0).index, 0);
  assert.equal(trackAt(spans, 97.99).index, 0);
  assert.equal(trackAt(spans, 98).index, 1);
  assert.equal(trackAt(spans, 291).index, 2);
  assert.equal(trackAt(spans, 9999).index, 2);
  assert.equal(trackAt(null, 5), null);
});

check('capítulos da mixagem inteira', () => {
  const spans = trackSpans(playlist, 4);
  const list = chapters(spans, { start: 0, end: 292 });
  assert.equal(chapterText(list, 292), '0:00 Primeira\n1:38 Segunda\n3:14 Terceira');
});

check('capítulos de um trecho: contam do zero do vídeo e descartam pontas curtas', () => {
  const spans = trackSpans(playlist, 4);
  // 95..200 pega 3 s da primeira, a segunda inteira e 6 s da terceira.
  assert.deepEqual(chapters(spans, { start: 95, end: 200 }), [{ time: 0, title: 'Segunda' }]);
});

check('capítulos com hora quando o vídeo passa de uma hora', () => {
  const long = [
    { name: 'A', duration: 1800 },
    { name: 'B', duration: 1900 },
  ];
  const spans = trackSpans(long, 0);
  assert.equal(chapterText(chapters(spans, { start: 0, end: 3700 }), 3700), '0:00:00 A\n0:30:00 B');
});

check('texto dinâmico: faixa, número e tempo', () => {
  const spans = trackSpans(playlist, 4);
  const at = time => fillTokens('{faixa} ({n}/{total}) · {tempo} de {duracao} · a seguir {proxima}', {
    time,
    spans,
    range: { start: 10, end: 292 },
  });
  assert.equal(at(75), 'Primeira (1/3) · 1:05 de 4:42 · a seguir Segunda');
  assert.equal(at(100), 'Segunda (2/3) · 1:30 de 4:42 · a seguir Terceira');
  assert.equal(at(250), 'Terceira (3/3) · 4:00 de 4:42 · a seguir ');
});

check('texto dinâmico: sem playlist o marcador continua visível', () => {
  assert.equal(
    fillTokens('{faixa} {tempo}', { time: 3, spans: [], range: { start: 0, end: 10 } }),
    '{faixa} 0:03',
  );
  assert.equal(fillTokens('sem nada', { time: 3, spans: null, range: { start: 0, end: 10 } }), 'sem nada');
});

check('artista e título: das tags, ou do nome "Artista - Título"', () => {
  assert.deepEqual(splitName('03 - Banda X - Noite.mp3'), { artist: 'Banda X', title: 'Noite' });
  assert.deepEqual(splitName('Só o nome.flac'), { artist: '', title: 'Só o nome' });
  assert.deepEqual(splitName('qualquer.mp3', { artist: 'A', title: 'T' }), { artist: 'A', title: 'T' });
  const spans = trackSpans([{ name: 'Banda - Faixa.mp3', duration: 10 }], 0);
  assert.equal(
    fillTokens('{artista} · {titulo}', { time: 1, spans, range: { start: 0, end: 10 } }),
    'Banda · Faixa',
  );
});

check('relógio', () => {
  assert.equal(clockText(0), '0:00');
  assert.equal(clockText(65.9), '1:05');
  assert.equal(clockText(3725), '1:02:05');
});

check('fade: preto nas pontas do trecho, nada fora dele', () => {
  const range = { start: 30, end: 90 };
  const fade = { in: 2, out: 4 };
  assert.equal(fadeLevel(30, range, fade), 1);
  assert.ok(near(fadeLevel(31, range, fade), 0.5));
  assert.equal(fadeLevel(60, range, fade), 0);
  assert.ok(near(fadeLevel(88, range, fade), 0.5));
  assert.equal(fadeLevel(90, range, fade), 1);
  assert.equal(fadeLevel(10, range, fade), 0);
  assert.equal(fadeLevel(31, range, { in: 0, out: 0 }), 0);
});

check('progresso: do vídeo e da faixa tocando, dentro do trecho', () => {
  const spans = trackSpans(playlist, 4);
  const range = { start: 50, end: 250 };
  assert.equal(progressAt(50, range, spans, 'video'), 0);
  assert.equal(progressAt(150, range, spans, 'video'), 0.5);
  assert.equal(progressAt(400, range, spans, 'video'), 1);
  // Primeira faixa: vai de 50 (corte) a 98 (troca).
  assert.ok(near(progressAt(74, range, spans, 'track'), 0.5));
  // Terceira: de 194 até 250 (fim do corte), não 292.
  assert.ok(near(progressAt(222, range, spans, 'track'), 0.5));
  // Sem playlist, a faixa é o vídeo inteiro.
  assert.equal(progressAt(150, range, null, 'track'), 0.5);
  assert.equal(progressAt(3, { start: 0, end: Number.POSITIVE_INFINITY }, null, 'video'), 0);
});

check('aparecer: janela contada do zero do vídeo, com fade', () => {
  const range = { start: 100, end: 400 };
  const title = { from: 0, to: 10, fade: 2 };
  assert.equal(appearAlpha(null, 50, range), 1);
  assert.equal(appearAlpha(title, 99, range), 0);
  assert.equal(appearAlpha(title, 100, range), 0);
  assert.equal(appearAlpha(title, 101, range), 0.5);
  assert.equal(appearAlpha(title, 105, range), 1);
  assert.equal(appearAlpha(title, 109, range), 0.5);
  assert.equal(appearAlpha(title, 111, range), 0);
  assert.equal(appearAlpha({ from: 30, to: null, fade: 0 }, 200, range), 1);
});

/* ------------------------------------------------------------------ letra */

check('LRC: carimbos, offset, repetição, intervalo e marcação por palavra', () => {
  const lines = parseLyrics(
    [
      '﻿[ti:Música]',
      '[ar:Artista]',
      '[offset:+500]',
      '[00:10.50]Primeira linha',
      '[00:12.00][00:30.00]Refrão',
      '[00:14.20]',
      '[00:20.123]Com <00:20.50>marcação <00:21.00>por palavra',
      'linha solta sem tempo',
    ].join('\r\n'),
  );
  assert.deepEqual(
    lines.map(l => [l.start === null ? null : Math.round(l.start * 1000) / 1000, l.end, l.text]),
    [
      [10, null, 'Primeira linha'],
      [11.5, 13.7, 'Refrão'],
      [19.623, null, 'Com marcação por palavra'],
      [29.5, null, 'Refrão'],
      [null, null, 'linha solta sem tempo'],
    ],
  );
});

check('LRC: ida e volta mantém tempos e o intervalo', () => {
  const lines = [makeLine('um', 1.25), makeLine('dois', 4, 6), makeLine('três', 9.5), makeLine('solta')];
  const back = parseLyrics(toLrc(lines));
  assert.deepEqual(
    back.map(l => [l.start, l.end, l.text]),
    [
      [1.25, null, 'um'],
      [4, 6, 'dois'],
      [9.5, null, 'três'],
      [null, null, 'solta'],
    ],
  );
});

check('SRT: leitura', () => {
  const lines = parseLyrics('1\n00:00:01,500 --> 00:00:03,000\nOlá <i>mundo</i>\n\n2\n00:01:02,000 --> 00:01:04,250\nSegunda\nlinha\n');
  assert.deepEqual(
    lines.map(l => [l.start, l.end, l.text]),
    [
      [1.5, 3, 'Olá mundo'],
      [62, 64.25, 'Segunda linha'],
    ],
  );
});

check('SRT: legenda do trecho começa no zero do vídeo', () => {
  const lines = [makeLine('antes', 1, 4), makeLine('dentro', 12), makeLine('fim', 20)];
  assert.equal(
    toSrt(lines, { start: 10, end: 25 }),
    '1\n00:00:02,000 --> 00:00:10,000\ndentro\n\n2\n00:00:10,000 --> 00:00:15,000\nfim\n',
  );
});

check('TTML (Apple Music): linha e palavra, entidades, sem vocal de fundo', () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word">
  <body><div begin="00:01.000" end="01:00.000">
    <p begin="00:01.000" end="00:03.500"><span begin="00:01.000" end="00:01.800">Rock</span> <span begin="00:02.000" end="00:03.500">&amp; roll</span><span ttm:role="x-bg"><span begin="3.0s" end="3.4s">(oh)</span></span></p>
    <p begin="1:02.25" end="65s">Segunda<br/>linha</p>
    <p>Sem tempo</p>
  </div></body>
</tt>`;
  const lines = parseLyrics(xml);
  assert.deepEqual(
    lines.map(l => [l.start, l.end, l.text]),
    [
      [1, 3.5, 'Rock & roll'],
      [62.25, 65, 'Segunda linha'],
      [null, null, 'Sem tempo'],
    ],
  );
});

check('texto puro entra sem sincronizar, sem linhas vazias', () => {
  const lines = parseLyrics('um\n\n  dois  \n\ntrês\n');
  assert.deepEqual(lines.map(l => [l.start, l.text]), [[null, 'um'], [null, 'dois'], [null, 'três']]);
});

check('linha visível: troca com as duas se cruzando, sem quadro vazio', () => {
  const lines = [makeLine('A', 10), makeLine('B', 14)];
  const fade = 0.4;
  assert.deepEqual(visibleLyrics(lines, 9.9, fade), []);
  const entering = visibleLyrics(lines, 10.2, fade);
  assert.equal(entering.length, 1);
  assert.equal(entering[0].phase, 'in');
  assert.ok(near(entering[0].alpha, 0.5));

  const swap = visibleLyrics(lines, 14.1, fade);
  assert.deepEqual(swap.map(v => [v.line.text, v.phase]), [['A', 'out'], ['B', 'in']]);
  assert.ok(near(swap[0].alpha, 0.75) && near(swap[1].alpha, 0.25));

  // Nothing between the two is ever fully dark.
  for (let t = 13.5; t < 14.6; t += 0.01) {
    const total = visibleLyrics(lines, t, fade).reduce((n, v) => n + v.alpha, 0);
    assert.ok(total > 0.99, `quadro apagado em ${t.toFixed(2)}`);
  }
});

check('linha visível: fim explícito some, última segura e depois sai', () => {
  const lines = [makeLine('A', 10, 12), makeLine('B', 20)];
  assert.equal(visibleLyrics(lines, 11, 0).length, 1);
  assert.equal(visibleLyrics(lines, 12.5, 0).length, 0);
  assert.equal(visibleLyrics(lines, 20 + LYRIC_HOLD - 0.1, 0)[0].line.text, 'B');
  assert.equal(visibleLyrics(lines, 20 + LYRIC_HOLD + 0.1, 0).length, 0);
  assert.equal(currentLyric(lines, 11), 0);
  assert.equal(currentLyric(lines, 15), -1);
  assert.equal(currentLyric(lines, 21), 1);
});

check('linha visível: não sincronizada nunca aparece', () => {
  const lines = [makeLine('sem tempo'), makeLine('com', 1)];
  assert.deepEqual(visibleLyrics(lines, 2, 0).map(v => v.line.text), ['com']);
});

check('linha visível: progresso do karaokê vai de 0 a 1 na duração da linha', () => {
  const lines = [makeLine('A', 10), makeLine('B', 14)];
  assert.ok(near(visibleLyrics(lines, 12, 0)[0].progress, 0.5));
});

check('linha visível: é função pura do tempo', () => {
  const lines = [makeLine('A', 1), makeLine('B', 3, 5), makeLine('C', 7)];
  const times = Array.from({ length: 300 }, (_, i) => i / 30);
  const forward = times.map(t => JSON.stringify(visibleLyrics(lines, t, 0.3)));
  const backward = [...times].reverse().map(t => JSON.stringify(visibleLyrics(lines, t, 0.3))).reverse();
  assert.deepEqual(forward, backward);
});

/** Words heard one after another, `gap` seconds apart, each lasting 0.3 s. */
const heard = (text, from = 0, gap = 0.5) =>
  text.split(' ').map((t, i) => ({ text: t, start: from + i * gap, end: from + i * gap + 0.3 }));

check('sync automático: cada verso começa na sua primeira palavra ouvida', () => {
  const lines = [makeLine('Eu vou te amar'), makeLine('até o fim'), makeLine('do mundo')];
  const words = heard('eu vou te amar até o fim do mundo', 10);
  const { lines: out, found } = alignLyrics(lines, words);
  assert.equal(found, 3);
  assert.deepEqual(out.map(l => l.start), [10, 12, 13.5]);
});

check('sync automático: palavra ouvida errada, improviso e [Music] não desalinham', () => {
  const lines = [makeLine('Coração partido'), makeLine('na madrugada fria'), makeLine('volta pra mim')];
  const words = [
    ...heard('[Music]', 0),
    ...heard('coracão partida', 5),
    ...heard('yeah yeah', 6.5),
    ...heard('na madrugada fria', 8),
    ...heard('vouta pa mim', 12),
  ];
  const { lines: out, found } = alignLyrics(lines, words);
  assert.equal(found, 3);
  assert.deepEqual(out.map(l => l.start), [5, 8, 12]);
});

check('sync automático: verso que não foi ouvido fica entre os vizinhos', () => {
  const lines = [makeLine('primeira linha aqui'), makeLine('xyz qwk'), makeLine('terceira linha')];
  const words = [...heard('primeira linha aqui', 0), ...heard('terceira linha', 10)];
  const { lines: out, found } = alignLyrics(lines, words);
  assert.equal(found, 2);
  assert.ok(out[1].start > out[0].start && out[1].start < out[2].start, String(out[1].start));
});

check('sync automático: refrão repetido cai na segunda vez que é cantado', () => {
  const chorus = 'fica comigo esta noite';
  const lines = [makeLine(chorus), makeLine('ponte no meio'), makeLine(chorus)];
  const words = [...heard(chorus, 0), ...heard('ponte no meio', 20), ...heard(chorus, 40)];
  const { lines: out } = alignLyrics(lines, words);
  assert.deepEqual(out.map(l => l.start), [0, 20, 40]);
});

check('sync automático: pausa instrumental fecha o verso de antes', () => {
  const lines = [makeLine('antes da pausa'), makeLine('depois dela')];
  const { lines: out } = alignLyrics(lines, [...heard('antes da pausa', 0), ...heard('depois dela', 20)]);
  assert.ok(near(out[0].end, 1.3 + 0.4), String(out[0].end));
  assert.equal(out[1].end, null);
});

check('transcrição sem letra: quebra em pausa, em ponto e a cada 8 palavras', () => {
  const words = [
    ...heard('um dois três.', 0),
    ...heard('quatro cinco', 1.5),
    ...heard('seis sete oito nove dez onze doze treze catorze', 5),
  ];
  assert.deepEqual(
    linesFromWords(words).map(l => [l.text, l.start]),
    [
      ['um dois três.', 0],
      ['quatro cinco', 1.5],
      ['seis sete oito nove dez onze doze treze', 5],
      ['catorze', 9],
    ],
  );
});

check('deslocar tudo nunca passa de zero', () => {
  const moved = shiftLines([makeLine('a', 0.2, 1), makeLine('b')], -0.5);
  assert.deepEqual(moved.map(l => [l.start, l.end]), [[0, 0.5], [null, null]]);
});

check('relógio da letra', () => {
  assert.equal(lyricClock(83.456), '1:23.46');
  assert.equal(parseClock('1:23.46'), 83.46);
  assert.equal(parseClock('83,5'), 83.5);
  assert.equal(parseClock('1:02:03.5'), 3723.5);
  assert.equal(parseClock('abc'), null);
});

check('cor na batida: mistura e tolera cor inválida', () => {
  assert.equal(mixColor('#000000', '#ffffff', 0), '#000000');
  assert.equal(mixColor('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixColor('#ff0000', '#0000ff', 1), '#0000ff');
  assert.equal(mixColor('#ff0000', '#0000ff', 3), '#0000ff');
  assert.equal(mixColor('#ff00', '#0000ff', 0.5), '#ff00');
});

/* --------------------------------------------------------------- projeto */

check('projeto 1.16 abre com letra, fade e cor na batida nos padrões', () => {
  const old = emptyProject();
  delete old.lyrics;
  for (const scene of old.scenes) {
    delete scene.lyrics;
    delete scene.fade;
    for (const layer of scene.visualizer.layers) delete layer.react;
  }
  const p = migrateProject(JSON.parse(JSON.stringify(old)));
  assert.deepEqual(p.lyrics, []);
  assert.equal(p.scenes[0].lyrics.on, true);
  assert.deepEqual(p.scenes[0].fade, { in: 0, out: 0 });
  assert.equal(p.scenes[0].visualizer.layers[0].react.on, false);
});

check('projeto de antes da 1.19: pulso ×3, porque agora segue a média e não o pico', () => {
  const old = emptyProject();
  old.scenes[0].visualizer.motion.bounce = 8;
  delete old.scenes[0].visualizer.shape.spread;
  const lifted = migrateProject(JSON.parse(JSON.stringify(old)));
  assert.equal(lifted.scenes[0].visualizer.motion.bounce, 24);
  assert.equal(lifted.scenes[0].visualizer.shape.spread, 0);
  // Saved again and reopened, it is not scaled a second time.
  const again = migrateProject(JSON.parse(JSON.stringify(lifted)));
  assert.equal(again.scenes[0].visualizer.motion.bounce, 24);
});

check('projeto de antes da 1.19: Cruzada no círculo vira Vertical, que é o que ela desenhava', () => {
  const old = emptyProject();
  const v = old.scenes[0].visualizer;
  delete v.shape.spread;
  v.shape.shape = 'circle';
  v.shape.reflection = 'across';
  v.layers[0].custom = { reflection: 'across' };
  const lifted = migrateProject(JSON.parse(JSON.stringify(old))).scenes[0].visualizer;
  assert.equal(lifted.shape.reflection, 'vertical');
  assert.equal(lifted.layers[0].custom.reflection, 'vertical');

  // On a flat shape "across" meant the same before and after.
  const flat = emptyProject();
  delete flat.scenes[0].visualizer.shape.spread;
  flat.scenes[0].visualizer.shape.shape = 'flat';
  flat.scenes[0].visualizer.shape.reflection = 'across';
  assert.equal(migrateProject(JSON.parse(JSON.stringify(flat))).scenes[0].visualizer.shape.reflection, 'across');

  // A scene that already has the separation field is the new "across".
  const now = emptyProject();
  now.scenes[0].visualizer.shape.reflection = 'across';
  assert.equal(migrateProject(JSON.parse(JSON.stringify(now))).scenes[0].visualizer.shape.reflection, 'across');
});

check('projeto de antes da 1.19 com poucas pontas por corrida abre sem suavizar, como era', () => {
  const lift = (barCount, reflection, spread) => {
    const p = emptyProject();
    const shape = p.scenes[0].visualizer.shape;
    Object.assign(shape, { barCount, reflection, smooth: true });
    if (spread === undefined) delete shape.spread;
    else shape.spread = spread;
    return migrateProject(JSON.parse(JSON.stringify(p))).scenes[0].visualizer.shape.smooth;
  };
  assert.equal(lift(32, '4-way'), false);
  assert.equal(lift(200, 'none'), true);
  // Saved by 1.19 or later: what is there stays.
  assert.equal(lift(32, '4-way', 0), true);
});

check('projeto v3 chega com acabamento (antes faltava e quebrava o desenho)', () => {
  const scene = makeScene('16:9');
  delete scene.post;
  delete scene.lyrics;
  const p = migrateProject({
    version: 3,
    name: 'antigo',
    fps: 30,
    audio: { path: 'a.mp3', name: 'a.mp3' },
    trim: { start: 0, end: null },
    scenes: [scene],
    activeScene: scene.id,
  });
  assert.equal(p.version, 4);
  assert.equal(p.tracks.length, 1);
  assert.equal(typeof p.scenes[0].post.grain, 'number');
  assert.equal(p.scenes[0].lyrics.transition, 'rise');
});

check('preset salvo: aplica o visual e mantém formato, nome, trecho e ids novos', () => {
  const source = makeScene('16:9');
  source.backdrop.color = '#123456';
  source.visualizer.layers = [makeVizLayer('#00ff00', 'A', 0)];
  source.lyrics.size = 99;
  const look = JSON.parse(JSON.stringify(lookOf(source)));

  const target = makeScene('9:16');
  target.name = 'Meu vertical';
  target.trim = { start: 10, end: 40 };
  const applied = applyLook(target, look);

  assert.equal(applied.id, target.id);
  assert.equal(applied.format, '9:16');
  assert.equal(applied.name, 'Meu vertical');
  assert.deepEqual(applied.trim, { start: 10, end: 40 });
  assert.equal(applied.backdrop.color, '#123456');
  assert.equal(applied.lyrics.size, 99);
  assert.equal(applied.visualizer.layers[0].color, '#00ff00');
  assert.notEqual(applied.visualizer.layers[0].id, source.visualizer.layers[0].id);
});

check('preset salvo: arquivo sem visualizer é recusado', () => {
  assert.throws(() => applyLook(makeScene('16:9'), { backdrop: {} }));
});

/* -------------------------------------------------------------- espectro */

/** One reading straight from the bins: no smoothing, no blur, no curve. */
const read = (bins, count, gain = 1, extra = {}) =>
  Array.from(
    new Smoother().bands('t', Uint8Array.from(bins), count, {
      smoothing: 0,
      gain,
      reference: 255,
      curve: 1,
      spatial: false,
      circular: false,
      ...extra,
    }),
  );

check('espectro: pico entre as amostras aparece com poucas pontas', () => {
  // Five points over 124 bins land one every 31. The kick at bin 15 sits in
  // the gap; reading one value per point leaves it out entirely.
  const bins = new Array(124).fill(20);
  bins[15] = 255;
  const out = read(bins, 5);
  assert.ok(out[0] > 0.6, `ponta do grave em ${out[0].toFixed(3)}`);
  // The kick sits near the edge of the first stretch and may spill into the
  // second; past that everything stays at the floor.
  assert.ok(out.slice(2).every(v => near(v, 20 / 255, 1e-3)), `vazou para ${out.map(v => v.toFixed(2))}`);
});

check('espectro: com mais pontas que a base continua interpolando', () => {
  const out = read([0, 255], 400);
  assert.ok(near(out[0], 0) && near(out[399], 1), `pontas em ${out[0]} e ${out[399]}`);
  assert.ok(near(out[200], 0.5, 0.01), `meio em ${out[200].toFixed(3)}`);
});

check('espectro: alargar engorda o pico sem baixar o topo', () => {
  const bins = new Array(40).fill(0);
  bins[20] = 255;
  const sharp = read(bins, 200);
  const wide = read(bins, 200, 1, { widen: 6 });
  const lit = v => v.filter(x => x > 0.4).length;
  assert.ok(lit(wide) >= lit(sharp) + 2, `pontas acesas ${lit(sharp)} → ${lit(wide)}`);
  assert.ok(Math.max(...wide) > 0.95, `topo caiu para ${Math.max(...wide).toFixed(2)}`);
});

check('espectro: suavizar arredonda o pico e espalha', () => {
  const bins = new Array(40).fill(0);
  bins[20] = 255;
  const sharp = read(bins, 200);
  const soft = read(bins, 200, 1, { soften: 8 });
  assert.ok(Math.max(...soft) < 0.8 * Math.max(...sharp), `topo continua em ${Math.max(...soft).toFixed(2)}`);
  const far = sharp.findIndex(v => v > 0) - 4;
  assert.ok(soft[far] > 0 && sharp[far] === 0, 'não espalhou para os vizinhos');
});

check('espectro: suavizar dá a volta só quando pedido', () => {
  const bins = new Array(40).fill(0);
  bins[0] = 255;
  const open = read(bins, 200, 1, { soften: 2 });
  const round = read(bins, 200, 1, { soften: 2, wrap: true });
  assert.equal(open[199], 0);
  assert.ok(round[199] > 0, 'a ponta não chegou do outro lado');
});

check('espectro: a separação roda sobre 200 pontos e não achata o grave', () => {
  // The back layer of seven at separation 0.8: 26 passes of softening and 19
  // of widening. Over the 23 bass bins that is a flat ring; over 200 points a
  // lobe survives, as in the reference.
  const bins = new Array(23).fill(0);
  bins[11] = 255;
  const back = read(bins, 200, 1, { soften: 26, widen: 19 });
  const mean = back.reduce((a, b) => a + b, 0) / back.length;
  assert.ok(Math.max(...back) > 2.5 * mean, `máximo ${Math.max(...back).toFixed(3)} contra média ${mean.toFixed(3)}`);
});

check('espectro: a sensibilidade multiplica e satura no topo', () => {
  const out = read([51, 102, 204], 400, 2);
  assert.ok(near(out[0], 0.4, 1e-3), `começo em ${out[0]}`);
  assert.ok(near(out[399], 1), `fim em ${out[399]}`);
  assert.ok(out.every((v, i) => i === 0 || v >= out[i - 1] - 1e-6), 'não sobe sempre');
});

console.log(`\n${passed} verificações passaram${process.exitCode ? ', alguma falhou' : ''}.`);
