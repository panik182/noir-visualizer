const PATHS: Record<string, string> = {
  brand: 'M4 14 L8 4 L12 14 M5.6 10.5 h4.8 M14 4 v10 M14 4 l4 10',
  geral: 'M3 4h14M3 9h14M3 14h8',
  audio: 'M3 10v2M6.5 6v10M10 3v14M13.5 7v8M17 10v2',
  fundo: 'M3 4h14v12H3zM3 12l4-4 3 3 3-4 4 5',
  visualizer: 'M10 3a7 7 0 100 14 7 7 0 100-14M10 7v-3M10 16v-3M7 10H4M16 10h-3',
  imagens: 'M3 5h14v10H3zM6.5 8.5a1 1 0 100-.01M3 13l4-3 4 3 3-2 3 2',
  texto: 'M4 5h12M10 5v10M7.5 15h5',
  letra: 'M3 5h8M3 9h8M3 13h5M15.5 13.5a1.6 1.6 0 1 1-3.2 0a1.6 1.6 0 1 1 3.2 0M15.5 13.5V4l2.5 1.3',
  elementos: 'M5 6a1 1 0 100-.01M14 5a1 1 0 100-.01M8 12a1 1 0 100-.01M15 13a1 1 0 100-.01M4 15a1 1 0 100-.01M11 8a1 1 0 100-.01',
  acabamento: 'M4 16 L8 6 L12 12 L14 9 L16 16 Z M3 4h14',
  play: 'M6 4l10 6-10 6z',
  pause: 'M6 4h3v12H6zM11 4h3v12h-3z',
};

const FILLED = new Set(['play', 'pause']);

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const d = PATHS[name];
  if (!d) return null;
  const filled = FILLED.has(name);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? 'none' : 'currentColor'}
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}
