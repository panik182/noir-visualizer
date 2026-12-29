import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type LyricLine,
  alignLyrics,
  currentLyric,
  linesFromWords,
  lyricClock,
  makeLine,
  parseClock,
  parseLyrics,
  shiftLines,
  toLrc,
  toSrt,
} from '../lyrics';
import type { WhisperInfo } from '../noir';
import { clockText } from '../timeline';
import type { LyricTransition } from '../types';
import { FontField, Group, Pair, Range, Row, Segmented, Swatch, Switch } from './controls';
import { type Api, GlowFields, GradientFields, Placement, ShadowFields } from './panels';

/**
 * A time field that only commits when you are done with it. Reformatting on
 * every keystroke would fight the typing; a value that does not parse is
 * dropped and the old one comes back.
 */
function ClockInput({
  value,
  onCommit,
}: {
  value: number | null;
  onCommit: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const shown = draft ?? (value === null ? '' : lyricClock(value));

  return (
    <input
      className="clock"
      value={shown}
      placeholder="–:––"
      spellCheck={false}
      aria-label="Início do verso"
      onFocus={() => {
        cancelled.current = false;
        setDraft(shown);
      }}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => {
        if (!cancelled.current && draft !== null) {
          if (draft.trim() === '') onCommit(null);
          else {
            const t = parseClock(draft);
            if (t !== null) onCommit(t);
          }
        }
        setDraft(null);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/**
 * Whisper's word times run a little late even with DTW (0.15–0.4 s on the
 * test sample). A line that appears a beat early reads right; one that
 * appears late reads as lag.
 */
const LEAD = 0.15;

const LANGUAGES = [
  { value: 'auto', label: 'Detectar' },
  { value: 'pt', label: 'Português' },
  { value: 'en', label: 'Inglês' },
  { value: 'es', label: 'Espanhol' },
];

/**
 * Timing from the voice itself, with a whisper.cpp the user already has. With
 * lines typed in, they are aligned to the words heard; with none, the words
 * become the lines.
 */
function AutoSync({
  api,
  lines,
  replace,
}: {
  api: Api;
  lines: LyricLine[];
  replace: (lines: LyricLine[], note: string) => void;
}) {
  const [info, setInfo] = useState<WhisperInfo | null>(null);
  const [language, setLanguage] = useState('auto');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.noir.whisper.info().then(setInfo).catch(() => {});
  }, []);

  const choose = async (kind: 'exe' | 'model') => {
    try {
      setError(null);
      setInfo(await window.noir.whisper.choose(kind));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const run = async () => {
    if (!api.audioPath) return;
    setError(null);
    setProgress(0);
    const off = window.noir.whisper.onProgress(setProgress);
    try {
      const heard = await window.noir.whisper.transcribe({
        audioPath: api.audioPath,
        start: api.range.start,
        end: api.range.end,
        language,
      });
      if (!heard) return;
      const words = heard.map(w => ({ ...w, start: Math.max(0, w.start - LEAD) }));
      if (words.length === 0) {
        setError('Nenhuma voz reconhecida neste trecho.');
      } else if (lines.some(l => l.text.trim())) {
        const result = alignLyrics(lines, words);
        replace(
          result.lines,
          `${result.found} de ${result.total} versos achados na voz; os outros ficaram entre os vizinhos. Confira ouvindo — Ctrl+Z desfaz.`,
        );
      } else {
        const made = linesFromWords(words);
        replace(made, `${made.length} versos transcritos da voz. Corrija o texto onde o ouvido errou.`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      off();
      setProgress(null);
    }
  };

  const length = Math.max(0, api.range.end - api.range.start);

  return (
    <Group title="Sincronizar sozinho">
      {!info?.ready ? (
        <>
          <p className="hint">
            Usa o whisper.cpp instalado no seu computador (gratuito, licença MIT) — a música não sai
            da máquina. Aponte o <b>whisper-cli</b> e um modelo <b>ggml-*.bin</b>. Para letra em
            português use um modelo sem ".en", como ggml-small.bin ou ggml-large-v3-turbo.bin.
          </p>
          <Row>
            <button type="button" onClick={() => choose('exe')}>
              {info?.exeOk ? 'whisper-cli ✓' : 'Escolher whisper-cli…'}
            </button>
            <button type="button" onClick={() => choose('model')}>
              {info?.modelOk ? 'Modelo ✓' : 'Escolher modelo…'}
            </button>
          </Row>
        </>
      ) : (
        <>
          <Segmented label="Idioma da letra" value={language} options={LANGUAGES} onChange={setLanguage} />
          <Row>
            <button
              type="button"
              className="primary wide"
              disabled={progress !== null || !api.audioPath}
              onClick={run}
            >
              {lines.length ? 'Sincronizar a letra pela voz' : 'Transcrever a letra da voz'}
            </button>
            {progress !== null && (
              <button type="button" onClick={() => window.noir.whisper.cancel()}>
                Cancelar
              </button>
            )}
          </Row>
          {progress !== null && <progress value={progress} max={1} />}
          <p className="hint">
            Ouve o trecho de {api.scene.name} ({clockText(length)}). Rode num trecho que tenha a letra
            inteira — uma faixa por vez numa mixagem.{' '}
            {length > 900 && 'Trecho longo: pode levar vários minutos. '}
            {!info.precise &&
              'Este modelo não tem tempo preciso por palavra (DTW): use um ggml oficial (tiny, base, small, medium, large) para os versos não entrarem adiantados.'}
          </p>
          <Row>
            <button type="button" onClick={() => choose('exe')}>
              Trocar whisper-cli…
            </button>
            <button type="button" onClick={() => choose('model')}>
              Trocar modelo…
            </button>
          </Row>
        </>
      )}
      {error && <p className="bad">{error}</p>}
    </Group>
  );
}

const TRANSITIONS: { value: LyricTransition; label: string }[] = [
  { value: 'fade', label: 'Aparecer' },
  { value: 'rise', label: 'Subir' },
  { value: 'zoom', label: 'Aproximar' },
];

export function LyricsPanel({ api }: { api: Api }) {
  const { project, scene, update } = api;
  const lines = project.lyrics;
  const style = scene.lyrics;

  const [paste, setPaste] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  // The ref is what the key handler reads; the state is what the list shows.
  const cursorRef = useRef(0);
  const [cursor, setCursorState] = useState(0);
  const setCursor = (n: number) => {
    cursorRef.current = n;
    setCursorState(n);
  };

  const timeRef = useRef(api.time);
  timeRef.current = api.time;

  const listRef = useRef<HTMLOListElement>(null);

  const synced = lines.filter(l => l.start !== null).length;
  const current = currentLyric(lines, api.time);

  const edit = useCallback(
    (fn: (lines: LyricLine[]) => LyricLine[]) => update(p => ({ ...p, lyrics: fn(p.lyrics) })),
    [update],
  );

  const setLine = (i: number, patch: Partial<LyricLine>) =>
    edit(all => all.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  /** The line under the cursor starts now; the cursor moves on to the next. */
  const stamp = useCallback(() => {
    const i = cursorRef.current;
    const t = timeRef.current;
    edit(all => (i < all.length ? all.map((l, j) => (j === i ? { ...l, start: t, end: null } : l)) : all));
    cursorRef.current = i + 1;
    setCursorState(i + 1);
  }, [edit]);

  /** The line just stamped ends now — an instrumental gap before the next one. */
  const close = useCallback(() => {
    const i = cursorRef.current - 1;
    const t = timeRef.current;
    edit(all =>
      i >= 0 && i < all.length && all[i].start !== null && t > (all[i].start as number)
        ? all.map((l, j) => (j === i ? { ...l, end: t } : l))
        : all,
    );
  }, [edit]);

  // While syncing, Enter stamps and Esc closes, wherever the focus is — except
  // in a text field, where Enter is still Enter.
  useEffect(() => {
    if (!syncing) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'text')) {
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        stamp();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [syncing, stamp, close]);

  // Keep the next line to stamp in view while working down a long lyric.
  useEffect(() => {
    if (!syncing) return;
    listRef.current?.querySelector('.lyric.next')?.scrollIntoView({ block: 'nearest' });
  }, [syncing, cursor]);

  /** Starts syncing at line `i`, replaying from the line before so the beat is in the ear. */
  const syncFrom = (i: number) => {
    setCursor(i);
    setSyncing(true);
    const before = lines
      .slice(0, i)
      .reverse()
      .find(l => l.start !== null);
    api.seek(Math.max(0, before?.start ?? api.range.start));
    if (!api.playing) api.togglePlay();
  };

  const load = (text: string, source: string) => {
    const parsed = parseLyrics(text);
    if (parsed.length === 0) {
      setNote(`Nada para usar em ${source}.`);
      return;
    }
    edit(() => parsed);
    setSyncing(false);
    setCursor(Math.max(0, parsed.findIndex(l => l.start === null)));
    const timed = parsed.filter(l => l.start !== null).length;
    setNote(
      `${parsed.length} versos de ${source}${timed ? `, ${timed} já com tempo` : ''}. Ctrl+Z volta o que havia antes.`,
    );
  };

  const set = (key: string, value: unknown) => api.set(`lyrics.${key}`, value);

  return (
    <>
      <Group title="Letra" collapsible={false}>
        {lines.length === 0 ? (
          <>
            <textarea
              className="lyric-paste"
              rows={8}
              value={paste}
              placeholder={'Cole a letra aqui, um verso por linha.\nTambém aceita LRC e SRT colados.'}
              onChange={e => setPaste(e.target.value)}
            />
            <Row>
              <button
                type="button"
                className="primary"
                disabled={!paste.trim()}
                onClick={() => {
                  load(paste, 'texto colado');
                  setPaste('');
                }}
              >
                Usar este texto
              </button>
              <button
                type="button"
                onClick={async () => {
                  const file = await window.noir.lyrics.open();
                  if (file) load(file.text, file.name);
                }}
              >
                Importar arquivo…
              </button>
            </Row>
            <p className="hint">
              .lrc e .srt chegam já sincronizados; texto puro você sincroniza tocando a música.
            </p>
          </>
        ) : (
          <>
            <dl className="facts">
              <div>
                <dt>Versos</dt>
                <dd>{lines.length}</dd>
              </div>
              <div>
                <dt>Com tempo</dt>
                <dd>{synced}</dd>
              </div>
            </dl>
            <Row>
              <button
                type="button"
                onClick={async () => {
                  const file = await window.noir.lyrics.open();
                  if (file) load(file.text, file.name);
                }}
              >
                Importar…
              </button>
              <button
                type="button"
                disabled={synced === 0}
                onClick={() => window.noir.files.saveText(toLrc(lines), project.name, 'lrc')}
              >
                Salvar .lrc…
              </button>
              <button
                type="button"
                disabled={synced === 0}
                title={`Legenda de ${scene.name}, contada do início do trecho — para enviar ao YouTube`}
                onClick={() =>
                  window.noir.files.saveText(toSrt(lines, api.range), `${project.name} - ${scene.name}`, 'srt')
                }
              >
                Salvar .srt…
              </button>
            </Row>
          </>
        )}
        {note && <p className="hint">{note}</p>}
      </Group>

      {api.duration > 0 && (
        <AutoSync
          api={api}
          lines={lines}
          replace={(next, message) => {
            edit(() => next);
            setSyncing(false);
            setNote(message);
          }}
        />
      )}

      {lines.length > 0 && (
        <Group title="Sincronizar" collapsible={false}>
          {syncing ? (
            <>
              <div className="sync-now">
                <span>{cursor < lines.length ? 'Próximo verso' : 'Fim da letra'}</span>
                <b>{lines[cursor]?.text ?? '—'}</b>
              </div>
              <Row>
                <button type="button" className="primary" disabled={cursor >= lines.length} onClick={stamp}>
                  Marcar (Enter)
                </button>
                <button type="button" disabled={cursor === 0} onClick={close}>
                  Fim do verso (Esc)
                </button>
                <button type="button" onClick={() => setSyncing(false)}>
                  Parar
                </button>
              </Row>
              <p className="hint">
                Aperte Enter quando cada verso começar. Esc encerra o verso que acabou de marcar,
                para uma pausa instrumental. Espaço pausa, ← volta 2 s, Ctrl+Z desfaz.
              </p>
            </>
          ) : (
            <>
              <Row>
                <button
                  type="button"
                  className="primary wide"
                  disabled={!api.duration}
                  onClick={() => {
                    const first = lines.findIndex(l => l.start === null);
                    syncFrom(first < 0 ? 0 : first);
                  }}
                >
                  {synced === 0
                    ? 'Sincronizar tocando'
                    : synced < lines.length
                      ? 'Continuar sincronizando'
                      : 'Sincronizar de novo do início'}
                </button>
              </Row>
              {!api.duration && <p className="hint">Importe a faixa primeiro, na seção Áudio.</p>}
            </>
          )}

          {synced > 0 && (
            <div className="ctl">
              <span className="ctl-label">Deslocar todos os versos</span>
              <Row>
                {[-1, -0.1, 0.1, 1].map(d => (
                  <button key={d} type="button" onClick={() => edit(all => shiftLines(all, d))}>
                    {d > 0 ? '+' : '−'}
                    {Math.abs(d).toString().replace('.', ',')}s
                  </button>
                ))}
              </Row>
            </div>
          )}

          <ol className="lyric-list" ref={listRef}>
            {lines.map((line, i) => (
              <li
                key={line.id}
                className={`lyric${i === current ? ' now' : ''}${syncing && i === cursor ? ' next' : ''}`}
              >
                <button
                  type="button"
                  className="lyric-go"
                  title={line.start === null ? 'Sem tempo ainda' : 'Ir para este verso'}
                  disabled={line.start === null}
                  onClick={() => line.start !== null && api.seek(line.start)}
                >
                  {i + 1}
                </button>
                <ClockInput value={line.start} onCommit={t => setLine(i, { start: t, end: null })} />
                <input
                  className="lyric-text"
                  value={line.text}
                  spellCheck={false}
                  aria-label={`Verso ${i + 1}`}
                  onChange={e => setLine(i, { text: e.target.value })}
                />
                <div className="item-actions">
                  <button
                    type="button"
                    title="Começa agora (no cursor)"
                    onClick={() => setLine(i, { start: api.time, end: null })}
                  >
                    ⏱
                  </button>
                  <button type="button" title="Sincronizar a partir deste verso" onClick={() => syncFrom(i)}>
                    ↧
                  </button>
                  <button
                    type="button"
                    title="Remover"
                    onClick={() => edit(all => all.filter((_, j) => j !== i))}
                  >
                    ✕
                  </button>
                </div>
              </li>
            ))}
          </ol>
          <Row>
            <button type="button" onClick={() => edit(all => [...all, makeLine('Novo verso')])}>
              + verso
            </button>
            <button
              type="button"
              disabled={synced === 0}
              onClick={() => edit(all => all.map(l => ({ ...l, start: null, end: null })))}
            >
              Limpar tempos
            </button>
            <button type="button" onClick={() => edit(() => [])}>
              Apagar letra
            </button>
          </Row>
        </Group>
      )}

      <Group title={`Estilo da letra — ${scene.name}`}>
        <Switch label="Mostrar a letra neste formato" value={style.on} onChange={v => set('on', v)} />
        <Segmented
          label="Entrada"
          value={style.transition}
          options={TRANSITIONS}
          onChange={v => set('transition', v)}
        />
        <Range
          label="Duração da troca"
          unit="s"
          min={0}
          max={1.5}
          step={0.05}
          value={style.fade}
          onChange={v => set('fade', v)}
        />
        <FontField label="Fonte" value={style.font} onChange={v => set('font', v)} />
        <Row>
          <button
            type="button"
            className={style.bold ? 'toggle on' : 'toggle'}
            onClick={() => set('bold', !style.bold)}
          >
            <b>N</b>
          </button>
          <button
            type="button"
            className={style.italic ? 'toggle on' : 'toggle'}
            onClick={() => set('italic', !style.italic)}
          >
            <i>I</i>
          </button>
        </Row>
        <Segmented
          label="Alinhamento"
          value={style.anchor}
          options={[
            { value: 'left' as const, label: 'Esquerda' },
            { value: 'center' as const, label: 'Centro' },
            { value: 'right' as const, label: 'Direita' },
          ]}
          onChange={v => set('anchor', v)}
        />
        <Pair>
          <Range label="Tamanho" min={12} max={200} value={style.size} onChange={v => set('size', v)} />
          <Range
            label="Largura máxima"
            unit="%"
            min={20}
            max={100}
            value={style.width}
            onChange={v => set('width', v)}
          />
        </Pair>
        <Placement base="lyrics" x={style.x} y={style.y} set={api.set} />
        <Pair>
          <Range
            label="Entre letras"
            min={-10}
            max={80}
            value={style.letterSpacing}
            onChange={v => set('letterSpacing', v)}
          />
          <Range
            label="Entre linhas"
            min={0.6}
            max={2.5}
            step={0.05}
            value={style.lineHeight}
            onChange={v => set('lineHeight', v)}
          />
        </Pair>
        <Pair>
          <Range
            label="Opacidade"
            unit="%"
            min={0}
            max={100}
            value={style.opacity}
            onChange={v => set('opacity', v)}
          />
          <Range label="Pulso no ritmo" min={0} max={40} value={style.pulse} onChange={v => set('pulse', v)} />
        </Pair>
        <Swatch label="Cor" value={style.color} onChange={v => set('color', v)} />
        <GradientFields base="lyrics.gradient" value={style.gradient} set={api.set} />
        <Switch
          label="Karaokê"
          hint="uma segunda cor varre o verso enquanto ele dura"
          value={style.karaoke}
          onChange={v => set('karaoke', v)}
        />
        {style.karaoke && (
          <Swatch label="Cor do karaokê" value={style.karaokeColor} onChange={v => set('karaokeColor', v)} />
        )}
      </Group>

      <Group title="Brilho da letra" open={style.glow.on}>
        <GlowFields base="lyrics.glow" value={style.glow} set={api.set} />
      </Group>

      <Group title="Sombra da letra" open={false}>
        <ShadowFields base="lyrics.shadow" value={style.shadow} set={api.set} />
      </Group>
    </>
  );
}
