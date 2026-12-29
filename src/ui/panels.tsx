import { useCallback, useEffect, useRef, useState } from 'react';
import { SPECTRUM_RANGES } from '../analysis';
import type { UpdateInfo } from '../noir';
import { trackFrom } from '../media';
import { PRESETS } from '../presets';
import { BASE_PRESETS } from '../presets-base';
import {
  type Appear,
  MIN_CHAPTER,
  type Span,
  TOKENS,
  type TrackSpan,
  chapterText,
  chapters,
  trackAt,
} from '../timeline';
import {
  type Glow,
  LAYER_REACT,
  MAX_GRADIENT_COLORS,
  type LayerShape,
  type Gradient,
  PARTICLE_SHAPES,
  type Post,
  type Project,
  type Scene,
  type Shadow,
  applyLook,
  lookOf,
  makeImage,
  makeParticles,
  makeText,
  makeVizLayer,
  mixDuration,
} from '../types';
import {
  Choice,
  FontField,
  Group,
  ItemList,
  Pair,
  Range,
  Row,
  Segmented,
  Swatch,
  Switch,
  Tabs,
  Text,
} from './controls';

export type Section =
  | 'geral'
  | 'audio'
  | 'visualizer'
  | 'fundo'
  | 'imagens'
  | 'texto'
  | 'letra'
  | 'elementos'
  | 'acabamento';

export type Api = {
  project: Project;
  /** The scene being edited — one format's worth of look. */
  scene: Scene;
  /** Sets one value inside the active scene, e.g. 'visualizer.shape.barCount'. */
  set: (path: string, value: unknown) => void;
  /** Sets one value on the project itself, e.g. 'fps' or 'trim.start'. */
  setProject: (path: string, value: unknown) => void;
  patchScene: (patch: Partial<Scene>) => void;
  patchProject: (patch: Partial<Project>) => void;
  pick: (kind: 'audio' | 'image' | 'video') => Promise<{ path: string; name: string } | null>;
  duration: number;
  analyzing: { phase: 'mix' | 'analyze'; ratio: number } | null;
  goTo: (section: Section) => void;
  section: Section;
  selection: Record<string, string | null>;
  select: (kind: string, id: string | null) => void;
  /** Functional update of the whole project, for edits that build on the last one. */
  update: (fn: (p: Project) => Project) => void;
  /** Playhead, in seconds into the mix. */
  time: number;
  playing: boolean;
  seek: (t: number) => void;
  togglePlay: () => void;
  /** Where each track sits in the mix; null when a duration is unknown. */
  spans: TrackSpan[] | null;
  /** What the scene being edited renders. */
  range: Span;
  /** The joined mix everything plays and exports from; null until prepared. */
  audioPath: string | null;
};

/**
 * The cover embedded in the track playing at the cursor (or the first one), as
 * a cached PNG. Null when the file carries none.
 */
async function coverAtCursor(api: Api) {
  const tracks = api.project.tracks;
  if (tracks.length === 0) return null;
  const track = tracks[trackAt(api.spans, api.time)?.index ?? 0] ?? tracks[0];
  const path = await window.noir.audio.cover(track.path);
  return path ? { path, name: `Capa — ${track.name}` } : null;
}

/** Copies text, falling back to the old selection route if the async API is refused. */
async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

const clock = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/* ------------------------------------------------------- blocos reusáveis */

export function GradientFields({ base, value, set }: { base: string; value: Gradient; set: Api['set'] }) {
  return (
    <>
      <Switch label="Degradê" value={value.on} onChange={v => set(`${base}.on`, v)} />
      {value.on && (
        <>
          {(value.stops ?? []).map((c, i) => (
            <div className="stop-row" key={`${i}-${c}`}>
              <Swatch
                label={`Cor ${i + 2}`}
                value={c}
                onChange={v =>
                  set(
                    `${base}.stops`,
                    (value.stops ?? []).map((x, j) => (j === i ? v : x)),
                  )
                }
              />
              <button
                type="button"
                title="Tirar esta cor"
                onClick={() => set(`${base}.stops`, (value.stops ?? []).filter((_, j) => j !== i))}
              >
                ✕
              </button>
            </div>
          ))}
          <Swatch
            label="Cor final"
            value={value.color2}
            onChange={v => set(`${base}.color2`, v)}
          />
          {(value.stops?.length ?? 0) + 2 < MAX_GRADIENT_COLORS && (
            <Row>
              <button
                type="button"
                onClick={() => set(`${base}.stops`, [...(value.stops ?? []), value.color2])}
              >
                + cor no meio
              </button>
            </Row>
          )}
          <Range
            label="Ângulo"
            unit="°"
            min={0}
            max={360}
            value={value.angle}
            onChange={v => set(`${base}.angle`, v)}
          />
        </>
      )}
    </>
  );
}

/** A time window inside the video for a text or an image — a title that only opens it. */
function AppearFields({ base, value, set }: { base: string; value: Appear | null | undefined; set: Api['set'] }) {
  return (
    <Group title="Quando aparece" open={Boolean(value)}>
      <Switch
        label="Só num trecho do vídeo"
        hint="contado do começo do vídeo"
        value={Boolean(value)}
        onChange={on => set(base, on ? { from: 0, to: 10, fade: 1 } : null)}
      />
      {value && (
        <>
          <Pair>
            <Range
              label="Entra em"
              unit="s"
              min={0}
              max={600}
              step={0.5}
              value={value.from}
              onChange={v => set(`${base}.from`, v)}
            />
            <Range
              label="Sai em"
              unit="s"
              min={0}
              max={600}
              step={0.5}
              value={value.to ?? 0}
              onChange={v => set(`${base}.to`, v > value.from ? v : null)}
            />
          </Pair>
          <Range
            label="Fade"
            unit="s"
            min={0}
            max={5}
            step={0.1}
            value={value.fade}
            onChange={v => set(`${base}.fade`, v)}
          />
          <p className="hint">
            {value.to === null
              ? `Aparece aos ${value.from}s e fica até o fim.`
              : `De ${value.from}s a ${value.to}s. "Sai em" no zero ou antes da entrada: fica até o fim.`}
          </p>
        </>
      )}
    </Group>
  );
}

export function GlowFields({ base, value, set }: { base: string; value: Glow; set: Api['set'] }) {
  return (
    <>
      <Switch label="Brilho" value={value.on} onChange={v => set(`${base}.on`, v)} />
      {value.on && (
        <>
          <Swatch label="Cor do brilho" value={value.color} onChange={v => set(`${base}.color`, v)} />
          <Pair>
            <Range
              label="Desfoque"
              min={0}
              max={100}
              value={value.blur}
              onChange={v => set(`${base}.blur`, v)}
            />
            <Range
              label="Força"
              min={0}
              max={100}
              value={value.scale}
              onChange={v => set(`${base}.scale`, v)}
            />
          </Pair>
        </>
      )}
    </>
  );
}

export function ShadowFields({ base, value, set }: { base: string; value: Shadow; set: Api['set'] }) {
  return (
    <>
      <Switch label="Sombra" value={value.on} onChange={v => set(`${base}.on`, v)} />
      {value.on && (
        <>
          <Swatch label="Cor da sombra" value={value.color} onChange={v => set(`${base}.color`, v)} />
          <Pair>
            <Range
              label="Desfoque"
              min={0}
              max={100}
              value={value.blur}
              onChange={v => set(`${base}.blur`, v)}
            />
            <Range
              label="Opacidade"
              unit="%"
              min={0}
              max={100}
              value={value.opacity}
              onChange={v => set(`${base}.opacity`, v)}
            />
          </Pair>
          <Pair>
            <Range
              label="Distância"
              min={0}
              max={100}
              value={value.distance}
              onChange={v => set(`${base}.distance`, v)}
            />
            <Range
              label="Ângulo"
              unit="°"
              min={0}
              max={360}
              value={value.angle}
              onChange={v => set(`${base}.angle`, v)}
            />
          </Pair>
        </>
      )}
    </>
  );
}

/** The shape controls a layer can take over from the shared Forma tab. */
function LayerShapeFields({
  base,
  value,
  circle,
  set,
}: {
  base: string;
  value: LayerShape;
  circle: boolean;
  set: Api['set'];
}) {
  return (
    <>
      <Segmented
        label="Estilo"
        value={value.style ?? 'bar'}
        options={[
          { value: 'bar' as const, label: 'Barra' },
          { value: 'point' as const, label: 'Ponto' },
          { value: 'solid' as const, label: 'Anel' },
          { value: 'blob' as const, label: 'Pétala' },
          { value: 'line' as const, label: 'Traço' },
          { value: 'wave' as const, label: 'Onda' },
        ]}
        onChange={val => set(`${base}.style`, val)}
      />
      <Segmented
        label="Reflexão"
        value={value.reflection ?? 'none'}
        options={[
          { value: 'none' as const, label: 'Nenhuma' },
          { value: 'vertical' as const, label: 'Vertical' },
          { value: 'across' as const, label: 'Cruzada' },
          { value: '3-way' as const, label: '3×' },
          { value: '3-turn' as const, label: '3↻' },
          { value: '4-way' as const, label: '4×' },
        ]}
        onChange={val => set(`${base}.reflection`, val)}
      />
      <Pair>
        <Range
          label="Quantidade"
          min={4}
          max={600}
          value={value.barCount ?? 64}
          onChange={val => set(`${base}.barCount`, val)}
        />
        <Range
          label="Espessura"
          unit="%"
          min={2}
          max={400}
          value={value.barWidth ?? 18}
          onChange={val => set(`${base}.barWidth`, val)}
        />
      </Pair>
      <Range
        label="Separação"
        unit="%"
        min={0}
        max={90}
        value={value.separation ?? 40}
        onChange={val => set(`${base}.separation`, val)}
      />
      <Pair>
        {circle && (
          <Range
            label="Diâmetro"
            unit="%"
            min={5}
            max={100}
            value={value.diameter ?? 40}
            onChange={val => set(`${base}.diameter`, val)}
          />
        )}
        <Range
          label="Altura da onda"
          unit="%"
          min={0}
          max={150}
          value={value.waveHeight ?? 70}
          onChange={val => set(`${base}.waveHeight`, val)}
        />
      </Pair>
      <Range
        label="Contraste do espectro"
        min={1}
        max={12}
        step={0.5}
        value={value.curve ?? 3}
        onChange={val => set(`${base}.curve`, val)}
      />
      <Range
        label="Rotação"
        unit="°"
        min={-180}
        max={180}
        value={value.rotation ?? 0}
        onChange={val => set(`${base}.rotation`, val)}
      />
      <Switch
        label="Suavizar"
        value={value.smooth ?? true}
        onChange={val => set(`${base}.smooth`, val)}
      />
      <Switch
        label="Inverter"
        hint="fica na base e se abre onde o som está mais fraco"
        value={value.invert ?? false}
        onChange={val => set(`${base}.invert`, val)}
      />
      {(value.style === 'solid' || value.style === 'blob') && (
        <Switch
          label="Centro vazado"
          hint="desligado, vira um disco atrás da imagem"
          value={value.hollow ?? true}
          onChange={val => set(`${base}.hollow`, val)}
        />
      )}
    </>
  );
}

export function Placement({
  base,
  x,
  y,
  set,
}: {
  base: string;
  x: number;
  y: number;
  set: Api['set'];
}) {
  return (
    <Pair>
      <Range label="Posição X" min={-100} max={100} value={x} onChange={v => set(`${base}.x`, v)} />
      <Range label="Posição Y" min={-100} max={100} value={y} onChange={v => set(`${base}.y`, v)} />
    </Pair>
  );
}

/* ------------------------------------------------------------ atualizações */

const UPDATE_TEXT: Record<UpdateInfo['status'], string> = {
  dev: 'Rodando a partir do código — atualização não se aplica aqui.',
  'no-portable': 'A pasta tem uma versão nova, mas sem o executável portátil correspondente.',
  unset: 'Escolha a pasta onde as novas versões são publicadas.',
  'no-manifest': 'A pasta escolhida não tem um latest.json.',
  'bad-manifest': 'O latest.json da pasta está ilegível.',
  incomplete: 'A pasta tem um latest.json, mas a build referenciada não está lá.',
  'same-folder': 'A pasta de atualização é a própria instalação.',
  current: 'Você já está na versão mais recente.',
  available: '',
};

function UpdateGroup() {
  const [info, setInfo] = useState<{ version: string; source: string; packaged: boolean } | null>(
    null,
  );
  const [found, setFound] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setInfo(await window.noir.update.info());
    setFound(await window.noir.update.check());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  if (!info) return null;

  return (
    <Group title="Aplicativo" open={false}>
      <dl className="facts">
        <div>
          <dt>Versão</dt>
          <dd>{info.version}</dd>
        </div>
        <div>
          <dt>Formato</dt>
          <dd style={{ fontSize: '0.8rem' }}>
            {!info.packaged
              ? 'código'
              : found?.mode === 'portable'
                ? 'portátil'
                : 'instalado'}
          </dd>
        </div>
      </dl>

      <p className="hint">
        {info.source ? info.source : 'Nenhuma pasta de atualização escolhida.'}
      </p>

      <Row>
        <button
          type="button"
          onClick={async () => {
            const picked = await window.noir.update.pickSource();
            if (picked) await refresh();
          }}
        >
          Escolher pasta…
        </button>
        <button type="button" onClick={refresh}>
          Verificar
        </button>
      </Row>

      {found?.status === 'available' ? (
        <>
          <p className="ok">
            Versão {found.version} disponível.
            {found.notes ? ` ${found.notes}` : ''}
          </p>
          <Row>
            <button
              type="button"
              className="primary wide"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                window.noir.update.apply().catch(() => setBusy(false));
              }}
            >
              {busy ? 'Atualizando e reiniciando…' : `Atualizar para ${found.version}`}
            </button>
          </Row>
          <p className="hint">
            {found.mode === 'portable'
              ? 'O aplicativo fecha, o novo executável é gravado ao lado, o antigo é apagado e a nova versão abre sozinha.'
              : 'O aplicativo fecha, os arquivos da pasta são trocados e ele abre de novo sozinho.'}{' '}
            Seus projetos e presets ficam onde estão.
          </p>
        </>
      ) : (
        found && <p className="hint">{UPDATE_TEXT[found.status]}</p>
      )}
    </Group>
  );
}

/* ------------------------------------------------------------------- geral */

const STEPS: { section: Section; label: string; hint: string }[] = [
  { section: 'geral', label: 'Preset', hint: 'Escolha um ponto de partida' },
  { section: 'audio', label: 'Áudio', hint: 'Importe a faixa e corte o trecho' },
  { section: 'fundo', label: 'Fundo', hint: 'Cor, imagem ou vídeo e o movimento' },
  { section: 'visualizer', label: 'Visualizer', hint: 'Forma, movimento e efeitos' },
  { section: 'imagens', label: 'Imagens', hint: 'Logo, capa e marcas' },
  { section: 'texto', label: 'Texto', hint: 'Título, artista e o que mais quiser' },
  { section: 'letra', label: 'Letra', hint: 'Cole, sincronize no ritmo e estilize' },
  { section: 'elementos', label: 'Elementos', hint: 'Partículas, brasas, fumaça' },
  { section: 'acabamento', label: 'Acabamento', hint: 'Grão, glitch, raios, estouro' },
];

export function GeneralPanel({ api, onExport }: { api: Api; onExport: () => void }) {
  const step = Math.max(
    0,
    STEPS.findIndex(s => s.section === api.section),
  );

  return (
    <>
      <Group title="Passo a passo" collapsible={false}>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s.section}>
              <button
                type="button"
                className={api.section === s.section ? 'on' : ''}
                onClick={() => api.goTo(s.section)}
              >
                <b>{i + 1}</b>
                <span>
                  {s.label}
                  <em>{s.hint}</em>
                </span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={onExport}>
              <b>{STEPS.length + 1}</b>
              <span>
                Exportar
                <em>Gerar o MP4</em>
              </span>
            </button>
          </li>
        </ol>
        <Row>
          <button
            type="button"
            disabled={step <= 0}
            onClick={() => api.goTo(STEPS[step - 1].section)}
          >
            Voltar
          </button>
          <button
            type="button"
            className="primary"
            onClick={() =>
              step >= STEPS.length - 1 ? onExport() : api.goTo(STEPS[step + 1].section)
            }
          >
            {step >= STEPS.length - 1 ? 'Exportar' : 'Próximo'}
          </button>
        </Row>
      </Group>

      <Group title="Presets">
        <div className="preset-grid">
          {PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              className="preset"
              onClick={() => api.patchScene(p.build())}
            >
              <span>{p.name}</span>
              <em>{p.hint}</em>
            </button>
          ))}
        </div>
      </Group>

      <Group title={`Base (${BASE_PRESETS.length})`} open={false}>
        <p className="hint">
          Pontos de partida para criar looks próprios. Aplicam só o visual: fundo, visualizer,
          textos e partículas.
        </p>
        <div className="preset-grid">
          {BASE_PRESETS.map(p => (
            <button
              key={p.id}
              type="button"
              className="preset"
              onClick={() => api.patchScene(p.build())}
            >
              <span>{p.name}</span>
              <em>{p.hint}</em>
            </button>
          ))}
        </div>
      </Group>

      <UserPresets api={api} />

      <Group title="Este formato">
        <Text
          label="Nome da aba"
          value={api.scene.name}
          onChange={v => api.set('name', v)}
        />
        <Segmented
          label="Formato"
          value={api.scene.format}
          options={[
            { value: '16:9' as const, label: '16:9' },
            { value: '9:16' as const, label: '9:16' },
            { value: '1:1' as const, label: '1:1' },
            { value: '4:5' as const, label: '4:5' },
          ]}
          onChange={v => api.set('format', v)}
        />
        <Segmented
          label="Quadros por segundo"
          value={String(api.project.fps)}
          options={[
            { value: '24', label: '24' },
            { value: '30', label: '30' },
            { value: '60', label: '60' },
          ]}
          onChange={v => api.setProject('fps', Number(v))}
        />
        <p className="hint">
          Áudio, trecho e quadros por segundo valem para o projeto inteiro. Fundo, visualizer,
          textos, imagens e elementos são só desta aba.
        </p>
      </Group>

      <UpdateGroup />
    </>
  );
}

/* ---------------------------------------------------------- meus presets */

type SavedPreset = { file: string; name: string; data: string };

/**
 * Looks the user saved, kept as files in the app's data folder. Saving one with
 * the same name replaces it. A look includes images, so a logo saved with it
 * comes back in the next video without being picked again.
 */
function UserPresets({ api }: { api: Api }) {
  const [list, setList] = useState<SavedPreset[]>([]);
  const [name, setName] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const found = await window.noir.project.listPresets().catch(() => []);
    setList(
      found
        .filter(p => typeof p.data === 'string' && typeof p.name === 'string')
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    );
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const save = async () => {
    const title = name.trim() || `${api.project.name} — ${api.scene.name}`;
    await window.noir.project.savePreset(
      title,
      JSON.stringify({ name: title, data: JSON.stringify(lookOf(api.scene)) }),
    );
    setName('');
    setNote(`"${title}" salvo.`);
    refresh();
  };

  const apply = (preset: SavedPreset) => {
    try {
      api.patchScene(applyLook(api.scene, JSON.parse(preset.data)));
      setNote(null);
    } catch {
      setNote(`"${preset.name}" está ilegível.`);
    }
  };

  return (
    <Group title="Meus presets">
      {list.length === 0 ? (
        <p className="hint">
          Salve o visual deste formato para reusar em outros vídeos — fundo, visualizer, textos,
          imagens, elementos, acabamento e estilo da letra.
        </p>
      ) : (
        <ul className="saved">
          {list.map(p => (
            <li key={p.file}>
              <button type="button" className="saved-name" onClick={() => apply(p)} title="Aplicar neste formato">
                {p.name}
              </button>
              <button
                type="button"
                title="Apagar"
                onClick={async () => {
                  await window.noir.project.deletePreset(p.file);
                  refresh();
                }}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <Text label="Nome" value={name} placeholder="Nome do preset" onChange={setName} />
      <Row>
        <button type="button" className="primary wide" onClick={save}>
          Salvar visual atual
        </button>
      </Row>
      {note && <p className="hint">{note}</p>}
    </Group>
  );
}

/* ------------------------------------------------------------------- áudio */

function TimeField({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (v: number) => void;
}) {
  const m = Math.floor(value / 60);
  const s = Math.floor(value % 60);
  const commit = (min: number, sec: number) =>
    onChange(Math.max(0, Math.min(max, min * 60 + sec)));

  return (
    <div className="ctl">
      <span className="ctl-label">{label}</span>
      <div className="time-field">
        <input
          type="number"
          min={0}
          value={m}
          onChange={e => commit(Number(e.target.value) || 0, s)}
        />
        <i>:</i>
        <input
          type="number"
          min={0}
          max={59}
          value={String(s).padStart(2, '0')}
          onChange={e => commit(m, Number(e.target.value) || 0)}
        />
      </div>
    </div>
  );
}

function Chapters({ api }: { api: Api }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (!api.spans) {
    return (
      <Group title="Capítulos do YouTube">
        <p className="hint">
          Alguma faixa está sem duração conhecida. Remova e adicione de novo para gerar os
          capítulos.
        </p>
      </Group>
    );
  }

  const list = chapters(api.spans, api.range);
  const length = api.range.end - api.range.start;
  const text = chapterText(list, length);

  return (
    <Group title="Capítulos do YouTube">
      <p className="hint">
        Para colar na descrição. Contam do início de {api.scene.name}; a troca de faixa fica no
        meio do crossfade.
      </p>
      <textarea className="chapters" readOnly rows={Math.min(10, Math.max(3, list.length))} value={text} />
      <Row>
        <button
          type="button"
          onClick={async () => {
            if (await copyText(text)) {
              setCopied(true);
              window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setCopied(false), 1600);
            }
          }}
        >
          {copied ? 'Copiado' : 'Copiar'}
        </button>
        <button
          type="button"
          onClick={() => window.noir.files.saveText(`${text}\n`, `${api.project.name} - capitulos`, 'txt')}
        >
          Salvar .txt…
        </button>
      </Row>
      {list.length < 3 && (
        <p className="hint">
          O YouTube só ativa capítulos a partir de 3, cada um com {MIN_CHAPTER}s ou mais.
        </p>
      )}
    </Group>
  );
}

export function AudioPanel({ api }: { api: Api }) {
  const { project, scene, duration } = api;
  const end = project.trim.end ?? duration;
  const tracks = project.tracks;

  // The scene either follows the project's trim or carries its own.
  const own = scene.trim;
  const ownEnd = own?.end ?? duration;

  const addTrack = async () => {
    const picked = await api.pick('audio');
    if (!picked) return;
    const track = await trackFrom(picked.path, picked.name);
    api.patchProject({
      tracks: [...tracks, track],
      // The first track names the project, as a single file used to.
      ...(tracks.length === 0 ? { name: track.name.replace(/\.[^.]+$/, '') } : {}),
    });
  };

  const move = (id: string, dir: -1 | 1) => {
    const i = tracks.findIndex(t => t.id === id);
    const j = i + dir;
    if (j < 0 || j >= tracks.length) return;
    const next = [...tracks];
    [next[i], next[j]] = [next[j], next[i]];
    api.patchProject({ tracks: next });
  };

  const expected = mixDuration(tracks, project.crossfade);

  return (
    <>
      <Group title="Faixas" collapsible={false}>
        {tracks.length === 0 && (
          <p className="hint">
            Uma faixa ou várias. Com mais de uma elas são emendadas numa mixagem contínua.
          </p>
        )}

        <ol className="tracks">
          {tracks.map((track, i) => (
            <li key={track.id}>
              <b>{i + 1}</b>
              <span>
                <input
                  className="track-name"
                  value={track.name}
                  spellCheck={false}
                  aria-label={`Nome da faixa ${i + 1}`}
                  title="Nome usado em {faixa} e nos capítulos"
                  onChange={e =>
                    api.patchProject({
                      // A typed name wins over the tags: artist and title are read off it.
                      tracks: tracks.map(t =>
                        t.id === track.id
                          ? { ...t, name: e.target.value, artist: undefined, title: undefined }
                          : t,
                      ),
                    })
                  }
                />
                <em>{track.duration > 0 ? clock(track.duration) : 'duração desconhecida'}</em>
              </span>
              <div className="item-actions">
                <button
                  type="button"
                  title="Subir"
                  disabled={i === 0}
                  onClick={() => move(track.id, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  title="Descer"
                  disabled={i === tracks.length - 1}
                  onClick={() => move(track.id, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  title="Remover"
                  onClick={() =>
                    api.patchProject({ tracks: tracks.filter(t => t.id !== track.id) })
                  }
                >
                  ✕
                </button>
              </div>
            </li>
          ))}
        </ol>

        <Row>
          <button type="button" className="primary wide" onClick={addTrack}>
            {tracks.length === 0 ? 'Importar faixa…' : 'Adicionar outra faixa…'}
          </button>
        </Row>

        {api.analyzing && (
          <p className="hint">
            {api.analyzing.phase === 'mix' ? 'Emendando as faixas' : 'Analisando o espectro'}…{' '}
            {Math.round(api.analyzing.ratio * 100)}%
          </p>
        )}
      </Group>

      {tracks.length > 1 && (
        <Group title="Transição" collapsible={false}>
          <Range
            label="Crossfade entre as faixas"
            unit="s"
            min={0}
            max={20}
            step={0.5}
            value={project.crossfade}
            onChange={v => api.patchProject({ crossfade: v })}
          />
          <p className="hint">
            {project.crossfade > 0
              ? `Cada faixa entra ${project.crossfade}s antes da anterior acabar, subindo enquanto a outra desce.`
              : 'Sem transição: uma faixa começa exatamente onde a anterior termina.'}
          </p>
          <dl className="facts">
            <div>
              <dt>Soma das faixas</dt>
              <dd>{clock(tracks.reduce((n, t) => n + t.duration, 0))}</dd>
            </div>
            <div>
              <dt>Mixagem final</dt>
              <dd>{clock(duration > 0 ? duration : expected)}</dd>
            </div>
          </dl>
        </Group>
      )}

      {duration > 0 && (
        <>
          <Group title="Trecho do projeto" collapsible={false}>
            <Pair>
              <TimeField
                label="Início"
                value={project.trim.start}
                max={duration}
                onChange={v => api.setProject('trim.start', Math.min(v, end - 1))}
              />
              <TimeField
                label="Fim"
                value={end}
                max={duration}
                onChange={v => api.setProject('trim.end', Math.max(v, project.trim.start + 1))}
              />
            </Pair>
            {(project.trim.start > 0 || project.trim.end !== null) && (
              <Row>
                <button
                  type="button"
                  onClick={() => api.patchProject({ trim: { start: 0, end: null } })}
                >
                  Usar a mixagem inteira
                </button>
              </Row>
            )}
          </Group>

          <Group title={`Trecho de ${scene.name}`} collapsible={false}>
            <Switch
              label="Trecho próprio deste formato"
              hint="para cortar um short de um vídeo longo"
              value={own !== null}
              onChange={v =>
                api.set(
                  'trim',
                  v
                    ? {
                        start: project.trim.start,
                        end: Math.min(project.trim.end ?? duration, project.trim.start + 60),
                      }
                    : null,
                )
              }
            />

            {own === null ? (
              <p className="hint">
                Seguindo o padrão do projeto: {clock(project.trim.start)} → {clock(end)} (
                {clock(Math.max(0, end - project.trim.start))}).
              </p>
            ) : (
              <>
                <Pair>
                  <TimeField
                    label="Início"
                    value={own.start}
                    max={duration}
                    onChange={v => api.set('trim.start', Math.min(v, ownEnd - 1))}
                  />
                  <TimeField
                    label="Fim"
                    value={ownEnd}
                    max={duration}
                    onChange={v => api.set('trim.end', Math.max(v, own.start + 1))}
                  />
                </Pair>
                <p className="hint">
                  Este formato renderiza {clock(Math.max(0, ownEnd - own.start))}.
                </p>
                <Row>
                  {[8, 15, 30, 60, 90].map(seconds => (
                    <button
                      key={seconds}
                      type="button"
                      onClick={() =>
                        api.set('trim', {
                          start: own.start,
                          end: Math.min(duration, own.start + seconds),
                        })
                      }
                    >
                      {seconds}s
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => api.set('trim', { start: own.start, end: null })}
                  >
                    Até o fim
                  </button>
                </Row>
              </>
            )}

            <Pair>
              <Range
                label="Fade de entrada"
                unit="s"
                min={0}
                max={10}
                step={0.5}
                value={scene.fade.in}
                onChange={v => api.set('fade.in', v)}
              />
              <Range
                label="Fade de saída"
                unit="s"
                min={0}
                max={10}
                step={0.5}
                value={scene.fade.out}
                onChange={v => api.set('fade.out', v)}
              />
            </Pair>
            <p className="hint">
              Do preto e do silêncio no começo, para o preto e o silêncio no fim — imagem e áudio
              juntos. Evita o corte seco num short tirado do meio da faixa.
            </p>
          </Group>

          {tracks.length > 1 && <Chapters api={api} />}
        </>
      )}
    </>
  );
}

/* -------------------------------------------------------------- visualizer */

type VizTab = 'camadas' | 'forma' | 'movimento' | 'efeitos';

export function VisualizerPanel({
  api,
  tab,
  setTab,
}: {
  api: Api;
  tab: VizTab;
  setTab: (t: VizTab) => void;
}) {
  const v = api.scene.visualizer;
  const selectedId = api.selection.vizLayer ?? v.layers[0]?.id ?? null;
  const index = v.layers.findIndex(l => l.id === selectedId);
  const layer = v.layers[index];

  return (
    <>
      <div className="panel-head">
        <Switch
          label="Visualizer"
          value={v.enabled}
          onChange={val => api.set('visualizer.enabled', val)}
        />
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        options={[
          { value: 'camadas' as const, label: 'Camadas' },
          { value: 'forma' as const, label: 'Forma' },
          { value: 'movimento' as const, label: 'Movimento' },
          { value: 'efeitos' as const, label: 'Efeitos' },
        ]}
      />

      {tab === 'camadas' && (
        <>
          <Group title="Camadas do espectro" collapsible={false}>
            <ItemList
              items={v.layers.map(l => ({ id: l.id, name: l.name, color: l.color }))}
              selected={selectedId}
              onSelect={id => api.select('vizLayer', id)}
              addLabel="camada"
              onAdd={() => {
                const next = makeVizLayer(
                  '#7c5cff',
                  `Camada ${v.layers.length + 1}`,
                  v.layers.length,
                );
                api.set('visualizer.layers', [...v.layers, next]);
                api.select('vizLayer', next.id);
              }}
              onRemove={id =>
                api.set(
                  'visualizer.layers',
                  v.layers.filter(l => l.id !== id),
                )
              }
              onMove={(id, dir) => {
                const i = v.layers.findIndex(l => l.id === id);
                const j = i + dir;
                if (j < 0 || j >= v.layers.length) return;
                const next = [...v.layers];
                [next[i], next[j]] = [next[j], next[i]];
                api.set('visualizer.layers', next);
              }}
            />
          </Group>

          {layer && (
            <Group title={layer.name} collapsible={false}>
              <Text
                label="Nome"
                value={layer.name}
                onChange={val => api.set(`visualizer.layers.${index}.name`, val)}
              />
              <Swatch
                label="Cor"
                value={layer.color}
                onChange={val => api.set(`visualizer.layers.${index}.color`, val)}
              />
              <GradientFields
                base={`visualizer.layers.${index}.gradient`}
                value={layer.gradient}
                set={api.set}
              />
              <Pair>
                <Range
                  label="Opacidade"
                  unit="%"
                  min={0}
                  max={100}
                  value={layer.opacity}
                  onChange={val => api.set(`visualizer.layers.${index}.opacity`, val)}
                />
                <Range
                  label="Escala"
                  unit="%"
                  min={10}
                  max={200}
                  value={layer.scale}
                  onChange={val => api.set(`visualizer.layers.${index}.scale`, val)}
                />
              </Pair>
              <Range
                label="Neon"
                unit="%"
                min={0}
                max={100}
                value={layer.neon}
                onChange={val => api.set(`visualizer.layers.${index}.neon`, val)}
              />
              <Switch
                label="Cor na batida"
                hint="muda de cor quando o grave bate"
                value={layer.react?.on ?? false}
                onChange={val =>
                  api.set(`visualizer.layers.${index}.react`, { ...(layer.react ?? LAYER_REACT), on: val })
                }
              />
              {layer.react?.on && (
                <Pair>
                  <Swatch
                    label="Cor do pico"
                    value={layer.react.color}
                    onChange={val => api.set(`visualizer.layers.${index}.react.color`, val)}
                  />
                  <Range
                    label="Quanto muda"
                    unit="%"
                    min={0}
                    max={100}
                    value={layer.react.amount}
                    onChange={val => api.set(`visualizer.layers.${index}.react.amount`, val)}
                  />
                </Pair>
              )}
              <Segmented
                label="Faixa do espectro"
                value={layer.range}
                options={SPECTRUM_RANGES.map(r => ({ value: r.value, label: r.label }))}
                onChange={val => api.set(`visualizer.layers.${index}.range`, val)}
              />
              <p className="hint">
                {SPECTRUM_RANGES.find(r => r.value === layer.range)?.hint}. Cada camada escolhe a
                sua — duas faixas diferentes se movem cada uma no seu tempo, em vez de subirem
                juntas.
              </p>

              <Pair>
                <Range
                  label="Esticar: de"
                  unit="%"
                  min={0}
                  max={99}
                  value={layer.band.from}
                  onChange={val =>
                    api.set(`visualizer.layers.${index}.band.from`, Math.min(val, layer.band.to - 1))
                  }
                />
                <Range
                  label="até"
                  unit="%"
                  min={1}
                  max={100}
                  value={layer.band.to}
                  onChange={val =>
                    api.set(`visualizer.layers.${index}.band.to`, Math.max(val, layer.band.from + 1))
                  }
                />
              </Pair>
              <p className="hint">
                Zoom dentro da faixa acima. 0–100 espalha a faixa inteira pela forma; uma janela
                estreita estica um pedaço dela pelos mesmos pontos.
              </p>
              <Row>
                {(
                  [
                    ['Tudo', 0, 100],
                    ['Início', 0, 40],
                    ['Meio', 30, 70],
                    ['Fim', 60, 100],
                  ] as const
                ).map(([label, from, to]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => api.set(`visualizer.layers.${index}.band`, { from, to })}
                  >
                    {label}
                  </button>
                ))}
              </Row>

              <Switch
                label="Forma própria desta camada"
                hint="ignora a aba Forma e usa os valores abaixo"
                value={layer.custom !== null}
                onChange={on =>
                  api.set(
                    `visualizer.layers.${index}.custom`,
                    on
                      ? {
                          style: v.shape.style,
                          barCount: v.shape.barCount,
                          barWidth: v.shape.barWidth,
                          separation: v.shape.separation,
                          reflection: v.shape.reflection,
                          diameter: v.shape.diameter,
                          waveHeight: v.shape.waveHeight,
                          smooth: v.shape.smooth,
                          invert: v.shape.invert,
                          curve: v.motion.curve,
                        }
                      : null,
                  )
                }
              />
              {layer.custom && (
                <LayerShapeFields
                  base={`visualizer.layers.${index}.custom`}
                  value={layer.custom}
                  circle={v.shape.shape === 'circle'}
                  set={api.set}
                />
              )}
            </Group>
          )}
        </>
      )}

      {tab === 'forma' && (
        <>
          <Group title="Forma" collapsible={false}>
            <Segmented
              label="Geometria"
              value={v.shape.shape}
              options={[
                { value: 'circle' as const, label: 'Círculo' },
                { value: 'flat' as const, label: 'Reta' },
              ]}
              onChange={val => api.set('visualizer.shape.shape', val)}
            />
            <Segmented
              label="Estilo"
              value={v.shape.style}
              options={[
                { value: 'bar' as const, label: 'Barra' },
                { value: 'point' as const, label: 'Ponto' },
                { value: 'solid' as const, label: 'Anel' },
                { value: 'blob' as const, label: 'Pétala' },
                { value: 'line' as const, label: 'Traço' },
                { value: 'wave' as const, label: 'Onda' },
              ]}
              onChange={val => api.set('visualizer.shape.style', val)}
            />
            {v.shape.style === 'wave' && (
              <p className="hint">
                Desenha o som em si — a forma de onda — em vez do espectro. Sobe e desce dos dois
                lados da base, como um osciloscópio.
              </p>
            )}
            {(v.shape.style === 'blob' || v.shape.style === 'line') && (
              <p className="hint">
                Curva lisa passando pelas pontas. Com poucas pontas e reflexão vira pétala ou
                estrela; com muitas, um contorno orgânico.
              </p>
            )}
            <Pair>
              <Range
                label="Quantidade"
                min={8}
                max={600}
                value={v.shape.barCount}
                onChange={val => api.set('visualizer.shape.barCount', val)}
              />
              <Range
                label="Espessura"
                min={1}
                max={400}
                value={v.shape.barWidth}
                onChange={val => api.set('visualizer.shape.barWidth', val)}
              />
            </Pair>
            <Range
              label="Separação"
              unit="%"
              min={0}
              max={95}
              value={v.shape.separation}
              onChange={val => api.set('visualizer.shape.separation', val)}
            />
            <Segmented
              label="Reflexão"
              value={v.shape.reflection}
              options={[
                { value: 'none' as const, label: 'Nenhuma' },
                { value: 'vertical' as const, label: 'Vertical' },
                { value: 'across' as const, label: 'Cruzada' },
                { value: '3-way' as const, label: '3×' },
                { value: '3-turn' as const, label: '3↻' },
                { value: '4-way' as const, label: '4×' },
              ]}
              onChange={val => api.set('visualizer.shape.reflection', val)}
            />
            <p className="hint">3× espelha cada lobo; 3↻ repete a mesma volta girada.</p>
            <Segmented
              label="Empilhamento das camadas"
              value={v.shape.layerMode}
              options={[
                { value: 'web' as const, label: 'Sobrepor' },
                { value: 'combo' as const, label: 'Combinar' },
                { value: 'stack' as const, label: 'Empilhar' },
                { value: 'scale' as const, label: 'Escalar' },
              ]}
              onChange={val => api.set('visualizer.shape.layerMode', val)}
            />
            {(v.shape.layerMode === 'web' || v.shape.layerMode === 'combo') && (
              <>
                <Range
                  label="Separação das camadas"
                  unit="%"
                  min={0}
                  max={200}
                  value={v.shape.spread}
                  onChange={val => api.set('visualizer.shape.spread', val)}
                />
                <p className="hint">
                  As camadas de trás ficam mais largas e mais redondas que a da frente, que
                  continua afiada.{' '}
                  {v.shape.layerMode === 'combo' && 'Em Combinar também ficam mais altas. '}
                  Em 0 todas seguem a mesma curva.
                </p>
              </>
            )}
            <Switch
              label="Suavizar"
              hint="interpola entre as bandas"
              value={v.shape.smooth}
              onChange={val => api.set('visualizer.shape.smooth', val)}
            />
            <Switch
              label="Inverter"
              hint="fica na base e se abre onde o som está mais fraco"
              value={v.shape.invert}
              onChange={val => api.set('visualizer.shape.invert', val)}
            />
            {(v.shape.style === 'solid' || v.shape.style === 'blob') && (
              <Switch
                label="Centro vazado"
                hint="desligado, vira um disco atrás da imagem"
                value={v.shape.hollow}
                onChange={val => api.set('visualizer.shape.hollow', val)}
              />
            )}
          </Group>

          <Group title="Tamanho e posição" collapsible={false}>
            {v.shape.shape === 'circle' && (
              <Range
                label="Diâmetro"
                unit="%"
                min={5}
                max={100}
                value={v.shape.diameter}
                onChange={val => api.set('visualizer.shape.diameter', val)}
              />
            )}
            <Range
              label="Altura da onda"
              unit="%"
              min={0}
              max={150}
              value={v.shape.waveHeight}
              onChange={val => api.set('visualizer.shape.waveHeight', val)}
            />
            <Pair>
              <Range
                label="Esticar largura"
                unit="%"
                min={20}
                max={300}
                value={v.shape.stretchX}
                onChange={val => api.set('visualizer.shape.stretchX', val)}
              />
              <Range
                label="Esticar altura"
                unit="%"
                min={20}
                max={300}
                value={v.shape.stretchY}
                onChange={val => api.set('visualizer.shape.stretchY', val)}
              />
            </Pair>
            <p className="hint">
              Estica a forma inteira num eixo — a mesma onda, mais larga ou mais alta. Não confunda
              com o "Esticar" da camada, que é zoom nas frequências.
            </p>
            <Range
              label="Rotação"
              unit="°"
              min={-180}
              max={180}
              value={v.shape.rotation}
              onChange={val => api.set('visualizer.shape.rotation', val)}
            />
            <p className="hint">
              Vira a forma parada, sem girar — põe o grave em outro lado ou deita as barras. A
              imagem central fica de pé; o Giro, em Movimento, soma por cima.
            </p>
            <Placement base="visualizer.shape" x={v.shape.x} y={v.shape.y} set={api.set} />
          </Group>

          {v.shape.shape === 'circle' && (
            <Group title="Imagem central">
              <Row>
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await api.pick('image');
                    if (picked) api.set('visualizer.media', picked.path);
                  }}
                >
                  {v.media ? 'Trocar imagem…' : 'Escolher imagem…'}
                </button>
                {api.project.tracks.length > 0 && (
                  <CoverButton api={api} onCover={c => api.set('visualizer.media', c.path)} />
                )}
                {v.media && (
                  <button type="button" onClick={() => api.set('visualizer.media', '')}>
                    Remover
                  </button>
                )}
              </Row>
              {v.media && (
                <Range
                  label="Tamanho da imagem"
                  unit="%"
                  min={10}
                  max={200}
                  value={v.shape.imageSize}
                  onChange={val => api.set('visualizer.shape.imageSize', val)}
                />
              )}
            </Group>
          )}
        </>
      )}

      {tab === 'movimento' && (
        <Group title="Movimento" collapsible={false}>
          <Range
            label="Contraste do espectro"
            min={1}
            max={12}
            step={0.5}
            value={v.motion.curve}
            onChange={val => api.set('visualizer.motion.curve', val)}
          />
          <Row>
            {(
              [
                ['Cheio', 1.5],
                ['Médio', 3],
                ['Pontudo', 6],
                ['Só picos', 10],
              ] as const
            ).map(([label, value]) => (
              <button
                key={label}
                type="button"
                onClick={() => api.set('visualizer.motion.curve', value)}
              >
                {label}
              </button>
            ))}
          </Row>
          <p className="hint">
            1 mostra o espectro como ele é. Quanto mais alto, mais só os picos sobrevivem — é o
            que separa uma ponta isolada de um anel que infla inteiro.
          </p>

          <Pair>
            <Range
              label="Sensibilidade"
              unit="%"
              min={25}
              max={300}
              value={v.motion.sensitivity}
              onChange={val => api.set('visualizer.motion.sensitivity', val)}
            />
            <Range
              label="Suavidade na queda"
              unit="%"
              min={0}
              max={90}
              value={v.motion.smoothing}
              onChange={val => api.set('visualizer.motion.smoothing', val)}
            />
          </Pair>
          <p className="hint">
            Em 100% o trecho mais alto da faixa chega à altura máxima; acima disso as partes calmas
            também chegam. A suavidade só segura a descida — a subida continua no tempo da batida.
          </p>

          <Range
            label="Atraso entre camadas"
            unit="q"
            min={0}
            max={8}
            value={v.motion.delay}
            onChange={val => api.set('visualizer.motion.delay', val)}
          />
          <p className="hint">
            Quadros de atraso de uma camada para a seguinte. É deslocamento no tempo de verdade,
            não suavização — por isso o rastro sai organizado.
          </p>
          <Range
            label="Pulso no ritmo"
            min={0}
            max={400}
            value={v.motion.bounce}
            onChange={val => api.set('visualizer.motion.bounce', val)}
          />
          <Range
            label="Tremor no ritmo"
            min={0}
            max={100}
            value={v.motion.rumble}
            onChange={val => api.set('visualizer.motion.rumble', val)}
          />
          <Range
            label="Deriva"
            min={0}
            max={100}
            value={v.motion.drift}
            onChange={val => api.set('visualizer.motion.drift', val)}
          />
          <Range
            label="Giro"
            unit="°/s"
            min={-60}
            max={60}
            value={v.motion.spin}
            onChange={val => api.set('visualizer.motion.spin', val)}
          />
        </Group>
      )}

      {tab === 'efeitos' && (
        <>
          <Group title="Brilho" collapsible={false}>
            <GlowFields base="visualizer.effects.glow" value={v.effects.glow} set={api.set} />
            {v.effects.glow.on && (
              <Segmented
                label="Tipo"
                value={v.effects.glow.type}
                options={[
                  { value: 'outer' as const, label: 'Externo' },
                  { value: 'inner' as const, label: 'Interno' },
                ]}
                onChange={val => api.set('visualizer.effects.glow.type', val)}
              />
            )}
            {v.effects.glow.on && v.layers.length > 1 && (
              <Switch
                label="Na cor de cada camada"
                value={Boolean(v.effects.glow.perLayer)}
                onChange={val => api.set('visualizer.effects.glow.perLayer', val)}
              />
            )}
            {api.scene.visualizer.media && (
              <Switch
                label="Brilho no logo"
                value={v.effects.logoGlow}
                onChange={val => api.set('visualizer.effects.logoGlow', val)}
              />
            )}
          </Group>

          <Group title="Fogo">
            <Range
              label="Brasa"
              unit="%"
              min={0}
              max={100}
              value={v.effects.fire}
              onChange={val => api.set('visualizer.effects.fire', val)}
            />
          </Group>

          <Group title="Sombra">
            <ShadowFields
              base="visualizer.effects.shadow"
              value={v.effects.shadow}
              set={api.set}
            />
          </Group>
        </>
      )}
    </>
  );
}

/* ------------------------------------------------------------------- fundo */

export function BackdropPanel({ api }: { api: Api }) {
  const b = api.scene.backdrop;

  return (
    <>
      <Group title="Fundo" collapsible={false}>
        <Segmented
          label="Modo"
          value={b.mode}
          options={[
            { value: 'color' as const, label: 'Cor' },
            { value: 'media' as const, label: 'Mídia' },
          ]}
          onChange={val => api.set('backdrop.mode', val)}
        />

        {b.mode === 'media' ? (
          <>
            <Row>
              <button
                type="button"
                onClick={async () => {
                  const picked = await api.pick('image');
                  if (picked)
                    api.set('backdrop.media', { kind: 'image', path: picked.path, name: picked.name });
                }}
              >
                Imagem…
              </button>
              <button
                type="button"
                onClick={async () => {
                  const picked = await api.pick('video');
                  if (picked)
                    api.set('backdrop.media', { kind: 'video', path: picked.path, name: picked.name });
                }}
              >
                Vídeo…
              </button>
              {api.project.tracks.length > 0 && (
                <CoverButton
                  api={api}
                  onCover={c => api.set('backdrop.media', { kind: 'image', path: c.path, name: c.name })}
                />
              )}
              {b.media && (
                <button type="button" onClick={() => api.set('backdrop.media', null)}>
                  Remover
                </button>
              )}
            </Row>
            {b.media && <p className="file">{b.media.name}</p>}
            {!b.media && <p className="hint">Nenhuma mídia escolhida — o fundo usa a cor abaixo.</p>}
            <Segmented
              label="Encaixe"
              value={b.fit}
              options={[
                { value: 'cover' as const, label: 'Preencher' },
                { value: 'contain' as const, label: 'Caber inteiro' },
              ]}
              onChange={val => api.set('backdrop.fit', val)}
            />
            <Segmented
              label="Alinhamento"
              value={b.align}
              options={[
                { value: 'center' as const, label: 'Centro' },
                { value: 'top' as const, label: 'Cima' },
                { value: 'bottom' as const, label: 'Baixo' },
                { value: 'left' as const, label: 'Esquerda' },
                { value: 'right' as const, label: 'Direita' },
              ]}
              onChange={val => api.set('backdrop.align', val)}
            />
            <p className="hint">
              Que lado da imagem fica quando ela sobra do quadro. Só muda algo no modo Preencher.
            </p>
            <Segmented
              label="Reflexão"
              value={b.reflection}
              options={[
                { value: 'none' as const, label: 'Nenhuma' },
                { value: '2-way' as const, label: '2×' },
                { value: '4-way' as const, label: '4×' },
              ]}
              onChange={val => api.set('backdrop.reflection', val)}
            />
            <Pair>
              <Range
                label="Zoom"
                unit="%"
                min={50}
                max={300}
                value={b.scale}
                onChange={val => api.set('backdrop.scale', val)}
              />
              <Range
                label="Rotação"
                unit="°"
                min={-180}
                max={180}
                value={b.rotate}
                onChange={val => api.set('backdrop.rotate', val)}
              />
            </Pair>
            <Placement base="backdrop" x={b.x} y={b.y} set={api.set} />
          </>
        ) : null}

        <Swatch label="Cor" value={b.color} onChange={val => api.set('backdrop.color', val)} />
        <GradientFields base="backdrop.gradient" value={b.gradient} set={api.set} />
      </Group>

      <Group title="Ajuste de imagem">
        <Switch
          label="Aplicar filtros"
          value={b.filter.on}
          onChange={val => api.set('backdrop.filter.on', val)}
        />
        {b.filter.on && (
          <>
            <Pair>
              <Range
                label="Desfoque"
                min={0}
                max={100}
                value={b.filter.blur}
                onChange={val => api.set('backdrop.filter.blur', val)}
              />
              <Range
                label="Brilho"
                unit="%"
                min={0}
                max={200}
                value={b.filter.brightness}
                onChange={val => api.set('backdrop.filter.brightness', val)}
              />
            </Pair>
            <Pair>
              <Range
                label="Contraste"
                unit="%"
                min={0}
                max={200}
                value={b.filter.contrast}
                onChange={val => api.set('backdrop.filter.contrast', val)}
              />
              <Range
                label="Saturação"
                unit="%"
                min={0}
                max={200}
                value={b.filter.saturation}
                onChange={val => api.set('backdrop.filter.saturation', val)}
              />
            </Pair>
            <Range
              label="Matiz"
              unit="°"
              min={-180}
              max={180}
              value={b.filter.hue}
              onChange={val => api.set('backdrop.filter.hue', val)}
            />
            <Swatch
              label="Tingir"
              value={b.filter.tint}
              onChange={val => api.set('backdrop.filter.tint', val)}
            />
            <Pair>
              <Range
                label="Força do tom"
                unit="%"
                min={0}
                max={100}
                value={b.filter.tintAmount}
                onChange={val => api.set('backdrop.filter.tintAmount', val)}
              />
              <Range
                label="Vinheta"
                unit="%"
                min={0}
                max={100}
                value={b.filter.vignette}
                onChange={val => api.set('backdrop.filter.vignette', val)}
              />
            </Pair>
          </>
        )}
      </Group>

      <Group title="Câmera">
        <Segmented
          label="Movimento"
          value={b.movement}
          options={[
            { value: 'none' as const, label: 'Parado' },
            { value: 'drift' as const, label: 'Deriva' },
            { value: 'rumble' as const, label: 'Tremor' },
            { value: 'zoom' as const, label: 'Zoom' },
          ]}
          onChange={val => api.set('backdrop.movement', val)}
        />
        {b.movement !== 'none' && (
          <Range
            label="Intensidade"
            min={0}
            max={100}
            value={b.intensity}
            onChange={val => api.set('backdrop.intensity', val)}
          />
        )}
        <Range
          label="Motion blur"
          unit="%"
          min={0}
          max={95}
          value={b.motionBlur}
          onChange={val => api.set('backdrop.motionBlur', val)}
        />
      </Group>
    </>
  );
}

/* ---------------------------------------------------------------- imagens */

/** Puts the embedded cover of the track at the cursor wherever `onCover` says. */
function CoverButton({
  api,
  onCover,
}: {
  api: Api;
  onCover: (cover: { path: string; name: string }) => void;
}) {
  const [missing, setMissing] = useState(false);
  return (
    <button
      type="button"
      title="A capa que vem embutida no arquivo da faixa tocando no cursor"
      onClick={async () => {
        const cover = await coverAtCursor(api);
        setMissing(!cover);
        if (cover) onCover(cover);
      }}
    >
      {missing ? 'Faixa sem capa' : 'Capa da faixa'}
    </button>
  );
}

export function ImagesPanel({ api }: { api: Api }) {
  const items = api.scene.images;
  const selectedId = api.selection.image ?? items[0]?.id ?? null;
  const index = items.findIndex(i => i.id === selectedId);
  const el = items[index];

  return (
    <>
      <Group title="Imagens" collapsible={false}>
        {api.project.tracks.length > 0 && (
          <Row>
            <CoverButton
              api={api}
              onCover={c => {
                const next = { ...makeImage(), name: c.name.slice(0, 32), src: c.path, size: 34 };
                api.set('images', [...items, next]);
                api.select('image', next.id);
              }}
            />
          </Row>
        )}
        <ItemList
          items={items.map(i => ({ id: i.id, name: i.name }))}
          selected={selectedId}
          empty="Logo, capa ou marca d'água — cada uma posicionada livremente."
          onSelect={id => api.select('image', id)}
          addLabel="imagem"
          onAdd={() => {
            const next = makeImage();
            api.set('images', [...items, next]);
            api.select('image', next.id);
          }}
          onRemove={id =>
            api.set(
              'images',
              items.filter(i => i.id !== id),
            )
          }
          onMove={(id, dir) => {
            const i = items.findIndex(x => x.id === id);
            const j = i + dir;
            if (j < 0 || j >= items.length) return;
            const next = [...items];
            [next[i], next[j]] = [next[j], next[i]];
            api.set('images', next);
          }}
        />
      </Group>

      {el && (
        <Group title={el.name} collapsible={false}>
          <Row>
            <button
              type="button"
              onClick={async () => {
                const picked = await api.pick('image');
                if (picked) {
                  api.set(`images.${index}.src`, picked.path);
                  api.set(`images.${index}.name`, picked.name);
                }
              }}
            >
              {el.src ? 'Trocar arquivo…' : 'Escolher arquivo…'}
            </button>
          </Row>
          {!el.src && <p className="hint">Sem arquivo — nada será desenhado.</p>}
          <Range
            label="Tamanho"
            unit="%"
            min={2}
            max={120}
            value={el.size}
            onChange={v => api.set(`images.${index}.size`, v)}
          />
          <Placement base={`images.${index}`} x={el.x} y={el.y} set={api.set} />
          <Pair>
            <Range
              label="Rotação"
              unit="°"
              min={-180}
              max={180}
              value={el.rotation}
              onChange={v => api.set(`images.${index}.rotation`, v)}
            />
            <Range
              label="Opacidade"
              unit="%"
              min={0}
              max={100}
              value={el.opacity}
              onChange={v => api.set(`images.${index}.opacity`, v)}
            />
          </Pair>
          <Pair>
            <Range
              label="Pulso no ritmo"
              min={0}
              max={60}
              value={el.pulse}
              onChange={v => api.set(`images.${index}.pulse`, v)}
            />
            <Range
              label="Giro"
              unit="°/s"
              min={-60}
              max={60}
              value={el.spin}
              onChange={v => api.set(`images.${index}.spin`, v)}
            />
          </Pair>
          <Switch
            label="Recortar em círculo"
            value={el.circle}
            onChange={v => api.set(`images.${index}.circle`, v)}
          />
          <GlowFields base={`images.${index}.glow`} value={el.glow} set={api.set} />
        </Group>
      )}
      {el && <AppearFields base={`images.${index}.appear`} value={el.appear} set={api.set} />}
    </>
  );
}

/* ------------------------------------------------------------------- texto */

export function TextPanel({ api }: { api: Api }) {
  const items = api.scene.texts;
  const selectedId = api.selection.text ?? items[0]?.id ?? null;
  const index = items.findIndex(i => i.id === selectedId);
  const el = items[index];

  return (
    <>
      <Group title="Textos" collapsible={false}>
        <ItemList
          items={items.map(i => ({ id: i.id, name: i.name || i.text.slice(0, 24) }))}
          selected={selectedId}
          empty="Título, artista, campos livres — quantos quiser."
          onSelect={id => api.select('text', id)}
          addLabel="texto"
          onAdd={() => {
            const next = makeText('Novo texto');
            api.set('texts', [...items, next]);
            api.select('text', next.id);
          }}
          onRemove={id =>
            api.set(
              'texts',
              items.filter(i => i.id !== id),
            )
          }
          onMove={(id, dir) => {
            const i = items.findIndex(x => x.id === id);
            const j = i + dir;
            if (j < 0 || j >= items.length) return;
            const next = [...items];
            [next[i], next[j]] = [next[j], next[i]];
            api.set('texts', next);
          }}
        />
      </Group>

      {el && (
        <>
          <Group title="Conteúdo" collapsible={false}>
            <Text
              label="Texto"
              multiline
              value={el.text}
              onChange={v => api.set(`texts.${index}.text`, v)}
            />
            <div className="tokens">
              {TOKENS.map(t => (
                <button
                  key={t.token}
                  type="button"
                  title={t.label}
                  onClick={() => api.set(`texts.${index}.text`, `${el.text}${t.token}`)}
                >
                  {t.token}
                </button>
              ))}
            </div>
            <p className="hint">
              Marcadores que mudam sozinhos: com várias faixas, {'{faixa}'} mostra a que está
              tocando — um "tocando agora" para mixagens longas.
            </p>
            <FontField
              label="Fonte"
              value={el.font}
              onChange={v => api.set(`texts.${index}.font`, v)}
            />
            <Row>
              <button
                type="button"
                className={el.bold ? 'toggle on' : 'toggle'}
                onClick={() => api.set(`texts.${index}.bold`, !el.bold)}
              >
                <b>N</b>
              </button>
              <button
                type="button"
                className={el.italic ? 'toggle on' : 'toggle'}
                onClick={() => api.set(`texts.${index}.italic`, !el.italic)}
              >
                <i>I</i>
              </button>
            </Row>
            <Segmented
              label="Alinhamento"
              value={el.anchor}
              options={[
                { value: 'left' as const, label: 'Esquerda' },
                { value: 'center' as const, label: 'Centro' },
                { value: 'right' as const, label: 'Direita' },
              ]}
              onChange={v => api.set(`texts.${index}.anchor`, v)}
            />
          </Group>

          <Group title="Tamanho e posição" collapsible={false}>
            <Range
              label="Tamanho"
              min={8}
              max={320}
              value={el.size}
              onChange={v => api.set(`texts.${index}.size`, v)}
            />
            <Placement base={`texts.${index}`} x={el.x} y={el.y} set={api.set} />
            <Pair>
              <Range
                label="Entre letras"
                min={-10}
                max={80}
                value={el.letterSpacing}
                onChange={v => api.set(`texts.${index}.letterSpacing`, v)}
              />
              <Range
                label="Entre linhas"
                min={0.6}
                max={2.5}
                step={0.05}
                value={el.lineHeight}
                onChange={v => api.set(`texts.${index}.lineHeight`, v)}
              />
            </Pair>
            <Pair>
              <Range
                label="Opacidade"
                unit="%"
                min={0}
                max={100}
                value={el.opacity}
                onChange={v => api.set(`texts.${index}.opacity`, v)}
              />
              <Range
                label="Pulso no ritmo"
                min={0}
                max={40}
                value={el.pulse}
                onChange={v => api.set(`texts.${index}.pulse`, v)}
              />
            </Pair>
          </Group>

          <Group title="Cor" collapsible={false}>
            <Swatch
              label="Cor"
              value={el.color}
              onChange={v => api.set(`texts.${index}.color`, v)}
            />
            <GradientFields
              base={`texts.${index}.gradient`}
              value={el.gradient}
              set={api.set}
            />
          </Group>

          <Group title="Brilho">
            <GlowFields base={`texts.${index}.glow`} value={el.glow} set={api.set} />
          </Group>

          <Group title="Sombra">
            <ShadowFields base={`texts.${index}.shadow`} value={el.shadow} set={api.set} />
          </Group>

          <AppearFields base={`texts.${index}.appear`} value={el.appear} set={api.set} />
        </>
      )}
    </>
  );
}

/* --------------------------------------------------------------- elementos */

function ProgressFields({ api }: { api: Api }) {
  const bar = api.scene.progress;
  const set = (key: string, value: unknown) => api.set(`progress.${key}`, value);

  return (
    <Group title="Barra de progresso" open={bar.on}>
      <Switch label="Mostrar barra de progresso" value={bar.on} onChange={v => set('on', v)} />
      {bar.on && (
        <>
          <Segmented
            label="Conta"
            value={bar.scope}
            options={[
              { value: 'video' as const, label: 'O vídeo inteiro' },
              { value: 'track' as const, label: 'A faixa tocando' },
            ]}
            onChange={v => set('scope', v)}
          />
          <Segmented
            label="Estilo"
            value={bar.style}
            options={[
              { value: 'bar' as const, label: 'Barra' },
              { value: 'segments' as const, label: 'Blocos' },
              { value: 'ring' as const, label: 'Anel' },
            ]}
            onChange={v => set('style', v)}
          />
          <Pair>
            <Range
              label={bar.style === 'ring' ? 'Diâmetro' : 'Largura'}
              unit="%"
              min={5}
              max={100}
              value={bar.width}
              onChange={v => set('width', v)}
            />
            <Range label="Espessura" min={1} max={40} value={bar.height} onChange={v => set('height', v)} />
          </Pair>
          <Placement base="progress" x={bar.x} y={bar.y} set={api.set} />
          <Pair>
            <Swatch label="Cor" value={bar.color} onChange={v => set('color', v)} />
            <Swatch label="Fundo da barra" value={bar.rest} onChange={v => set('rest', v)} />
          </Pair>
          <Range
            label="Opacidade do fundo"
            unit="%"
            min={0}
            max={100}
            value={bar.restOpacity}
            onChange={v => set('restOpacity', v)}
          />
          <Switch label="Marcador na ponta" value={bar.knob} onChange={v => set('knob', v)} />
          <GlowFields base="progress.glow" value={bar.glow} set={api.set} />
          <p className="hint">
            Em volta do logo: estilo Anel com a mesma posição e o diâmetro do visualizer.
          </p>
        </>
      )}
    </Group>
  );
}

export function ElementsPanel({ api }: { api: Api }) {
  const items = api.scene.particles;
  const selectedId = api.selection.particle ?? items[0]?.id ?? null;
  const index = items.findIndex(i => i.id === selectedId);
  const el = items[index];

  return (
    <>
      <ProgressFields api={api} />

      <Group title="Elementos" collapsible={false}>
        <ItemList
          items={items.map(i => ({ id: i.id, name: i.name, color: i.color }))}
          selected={selectedId}
          empty="Partículas, brasas, fumaça — camadas de atmosfera atrás do visualizer."
          onSelect={id => api.select('particle', id)}
          addLabel="elemento"
          onAdd={() => {
            const next = makeParticles();
            api.set('particles', [...items, next]);
            api.select('particle', next.id);
          }}
          onRemove={id =>
            api.set(
              'particles',
              items.filter(i => i.id !== id),
            )
          }
          onMove={(id, dir) => {
            const i = items.findIndex(x => x.id === id);
            const j = i + dir;
            if (j < 0 || j >= items.length) return;
            const next = [...items];
            [next[i], next[j]] = [next[j], next[i]];
            api.set('particles', next);
          }}
        />
      </Group>

      {el && (
        <Group title={el.name} collapsible={false}>
          <Choice
            label="Tipo"
            value={el.shape}
            options={PARTICLE_SHAPES}
            onChange={v => {
              api.set(`particles.${index}.shape`, v);
              const label = PARTICLE_SHAPES.find(s => s.value === v)?.label;
              if (label) api.set(`particles.${index}.name`, label);
            }}
          />
          {el.shape === 'image' && (
            <>
              <Row>
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await api.pick('image');
                    if (picked) api.set(`particles.${index}.src`, picked.path);
                  }}
                >
                  {el.src ? 'Trocar imagem…' : 'Escolher imagem…'}
                </button>
              </Row>
              <p className="hint">
                {el.src
                  ? 'Cada partícula vira esta imagem. Com brilho ligado o custo é por partícula — use menos.'
                  : 'Escolha um PNG com fundo transparente: pétala, nota, logo pequeno.'}
              </p>
            </>
          )}
          <Segmented
            label="Direção"
            value={el.direction}
            options={[
              { value: 'out' as const, label: 'Do centro' },
              { value: 'up' as const, label: 'Sobe' },
              { value: 'down' as const, label: 'Desce' },
              { value: 'left' as const, label: 'Esquerda' },
              { value: 'right' as const, label: 'Direita' },
            ]}
            onChange={v => api.set(`particles.${index}.direction`, v)}
          />
          <Swatch
            label="Cor"
            value={el.color}
            onChange={v => api.set(`particles.${index}.color`, v)}
          />
          <Pair>
            <Range
              label="Quantidade"
              min={0}
              max={400}
              value={el.count}
              onChange={v => api.set(`particles.${index}.count`, v)}
            />
            <Range
              label="Tamanho"
              min={0.5}
              max={40}
              step={0.5}
              value={el.size}
              onChange={v => api.set(`particles.${index}.size`, v)}
            />
          </Pair>
          <Pair>
            <Range
              label="Velocidade"
              min={0}
              max={200}
              value={el.speed}
              onChange={v => api.set(`particles.${index}.speed`, v)}
            />
            <Range
              label="Opacidade"
              unit="%"
              min={0}
              max={100}
              value={el.opacity}
              onChange={v => api.set(`particles.${index}.opacity`, v)}
            />
          </Pair>
          <Range
            label="Espalhamento"
            unit="%"
            min={5}
            max={140}
            value={el.spread}
            onChange={v => api.set(`particles.${index}.spread`, v)}
          />
          <Range
            label="Acelerar com a batida"
            unit="%"
            min={0}
            max={300}
            value={el.reaction}
            onChange={v => api.set(`particles.${index}.reaction`, v)}
          />
          <p className="hint">
            Quanto uma batida arremessa as partículas. 0 ignora a música. Reage ao ataque do grave,
            então quanto mais batidas a faixa tem, mais elas correm.
          </p>
          <Switch
            label="Brilho"
            value={el.glow}
            onChange={v => api.set(`particles.${index}.glow`, v)}
          />
        </Group>
      )}
    </>
  );
}

/* -------------------------------------------------------------- acabamento */

const FINISH: {
  key: keyof Post;
  label: string;
  hint: string;
  color?: keyof Post;
  max?: number;
  unit?: string;
}[] = [
  { key: 'grain', label: 'Grão de filme', hint: 'textura analógica sobre tudo' },
  { key: 'scanlines', label: 'Linhas de TV', hint: 'listras horizontais, ar de CRT' },
  { key: 'chromatic', label: 'Aberração cromática', hint: 'separa vermelho e ciano no ritmo' },
  { key: 'glitch', label: 'Glitch', hint: 'fatias deslocadas nos picos' },
  { key: 'zoomBlur', label: 'Borrão radial', hint: 'arrasta a imagem para fora na batida' },
  { key: 'pixelate', label: 'Pixelado', hint: 'mosaico' },
  { key: 'flash', label: 'Estouro na batida', hint: 'clarão no grave', color: 'flashColor' },
  { key: 'rays', label: 'Raios de luz', hint: 'feixes girando do centro', color: 'raysColor' },
  { key: 'ripple', label: 'Ondas', hint: 'anéis que abrem do centro', color: 'rippleColor' },
  {
    key: 'kaleido',
    label: 'Caleidoscópio',
    hint: 'espelha fundo e visualizer em fatias; textos e letra ficam por cima',
    max: 16,
    unit: 'fatias',
  },
];

export function FinishPanel({ api }: { api: Api }) {
  const post = api.scene.post;
  const anyOn = FINISH.some(f => (post[f.key] as number) > 0);

  return (
    <>
      <Group title={`Acabamento de ${api.scene.name}`} collapsible={false}>
        <p className="hint">
          Efeitos sobre o quadro pronto. Cada um só custa tempo de render quando está acima de
          zero — em zero, o passo nem roda.
        </p>
        {anyOn && (
          <Row>
            <button
              type="button"
              onClick={() => {
                for (const f of FINISH) api.set(`post.${f.key}`, 0);
              }}
            >
              Desligar todos
            </button>
          </Row>
        )}
      </Group>

      {FINISH.map(effect => (
        <Group key={effect.key} title={effect.label} open={(post[effect.key] as number) > 0}>
          <Range
            label={effect.hint}
            unit={effect.unit ?? '%'}
            min={0}
            max={effect.max ?? 100}
            value={post[effect.key] as number}
            onChange={v => api.set(`post.${effect.key}`, v)}
          />
          {effect.color && (post[effect.key] as number) > 0 && (
            <Swatch
              label="Cor"
              value={post[effect.color] as string}
              onChange={v => api.set(`post.${effect.color}`, v)}
            />
          )}
        </Group>
      ))}
    </>
  );
}
