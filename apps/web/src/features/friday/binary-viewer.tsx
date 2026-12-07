import { Download, FileQuestion, Maximize2, Minus, Plus, Scan } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { rawFileUrl } from '@/api/git';
import type { RepoTarget } from '@/api/git';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { fetchChunk, formatBytes, hexRows, previewKind } from './binary-preview';

interface ViewerProps {
  target: RepoTarget;
  path: string;
  size: number;
  /** Changes when the file on disk changes, to reload it. */
  version?: string | null;
}

/** Shows a file that is not text: images, PDFs, audio, video, fonts, or its bytes in hex. */
export function BinaryViewer(props: ViewerProps) {
  const kind = previewKind(props.path);
  const src = `${rawFileUrl(props.target, props.path)}${props.version ? `&v=${props.version.slice(0, 12)}` : ''}`;
  const name = props.path.split('/').pop() ?? props.path;
  return (
    <div
      className="absolute inset-0 flex flex-col bg-bg"
      data-testid="friday-binary-viewer"
      data-kind={kind}
    >
      {kind === 'image' && <ImageViewer src={src} name={name} size={props.size} />}
      {kind === 'pdf' && (
        <iframe title={`PDF ${name}`} src={src} className="h-full w-full border-0 bg-surface" />
      )}
      {(kind === 'audio' || kind === 'video') && (
        <MediaViewer kind={kind} src={src} name={name} size={props.size} />
      )}
      {kind === 'font' && <FontViewer src={src} name={name} size={props.size} />}
      {kind === 'hex' && <HexViewer src={src} name={name} size={props.size} />}
    </div>
  );
}

function Toolbar({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 text-2xs text-fg-muted">
      {children}
    </div>
  );
}

function DownloadButton({ src, name }: { src: string; name: string }) {
  return (
    <Button asChild size="xs" variant="ghost" className="ml-auto">
      <a href={src} download={name}>
        <Download /> Download
      </a>
    </Button>
  );
}

const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];

export function ImageViewer({ src, name, size }: { src: string; name: string; size: number }) {
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const step = (dir: 1 | -1) => {
    setFit(false);
    const index = ZOOMS.findIndex((z) => z >= zoom - 1e-9);
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (index === -1 ? 4 : index) + dir))];
    setZoom(next ?? 1);
  };
  return (
    <>
      <Toolbar>
        <span className="font-mono text-fg">{name}</span>
        {dims && (
          <span className="font-mono">
            {dims.w} × {dims.h}
          </span>
        )}
        {size > 0 && <span className="font-mono">{formatBytes(size)}</span>}
        <span className="mx-1 h-4 w-px bg-border" />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Zoom out"
          onClick={() => step(-1)}
          disabled={!fit && zoom <= ZOOMS[0]!}
        >
          <Minus />
        </Button>
        <span className="w-10 text-center font-mono">
          {fit ? 'Fit' : `${Math.round(zoom * 100)}%`}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Zoom in"
          onClick={() => step(1)}
          disabled={!fit && zoom >= ZOOMS.at(-1)!}
        >
          <Plus />
        </Button>
        <Button
          size="xs"
          variant={fit ? 'secondary' : 'ghost'}
          aria-pressed={fit}
          onClick={() => setFit(true)}
        >
          <Maximize2 /> Fit
        </Button>
        <Button
          size="xs"
          variant={!fit && zoom === 1 ? 'secondary' : 'ghost'}
          onClick={() => {
            setFit(false);
            setZoom(1);
          }}
        >
          <Scan /> 100%
        </Button>
        <DownloadButton src={src} name={name} />
      </Toolbar>
      <div
        className={cn(
          'min-h-0 flex-1 overflow-auto',
          fit && 'flex items-center justify-center p-4',
        )}
        // A checkerboard shows transparency.
        style={{
          backgroundImage:
            'linear-gradient(45deg, var(--surface-active) 25%, transparent 25%), linear-gradient(-45deg, var(--surface-active) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--surface-active) 75%), linear-gradient(-45deg, transparent 75%, var(--surface-active) 75%)',
          backgroundSize: '16px 16px',
          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
        }}
      >
        {failed ? (
          <p className="m-auto p-6 text-center text-xs text-fg-muted">
            This image could not be displayed by the browser.
          </p>
        ) : (
          <div className={cn(!fit && 'flex min-h-full min-w-full items-center justify-center p-4')}>
            <img
              src={src}
              alt={name}
              draggable={false}
              onLoad={(e) =>
                setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
              }
              onError={() => setFailed(true)}
              className={cn(
                'block shadow-raised [image-rendering:auto]',
                fit && 'max-h-full max-w-full object-contain',
              )}
              style={
                fit || !dims
                  ? undefined
                  : {
                      width: dims.w * zoom,
                      height: dims.h * zoom,
                      maxWidth: 'none',
                      imageRendering: zoom >= 2 ? 'pixelated' : 'auto',
                    }
              }
            />
          </div>
        )}
      </div>
    </>
  );
}

function MediaViewer({
  kind,
  src,
  name,
  size,
}: {
  kind: 'audio' | 'video';
  src: string;
  name: string;
  size: number;
}) {
  return (
    <>
      <Toolbar>
        <span className="font-mono text-fg">{name}</span>
        {size > 0 && <span className="font-mono">{formatBytes(size)}</span>}
        <DownloadButton src={src} name={name} />
      </Toolbar>
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        {kind === 'audio' ? (
          <audio controls src={src} className="w-full max-w-xl" aria-label={name} />
        ) : (
          <video controls src={src} className="max-h-full max-w-full" aria-label={name} />
        )}
      </div>
    </>
  );
}

let fontCounter = 0;

function FontViewer({ src, name, size }: { src: string; name: string; size: number }) {
  const [family, setFamily] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const id = `stark-preview-${++fontCounter}`;
    const face = new FontFace(id, `url(${JSON.stringify(src)})`);
    let cancelled = false;
    face
      .load()
      .then((loaded) => {
        if (cancelled) return;
        document.fonts.add(loaded);
        setFamily(id);
      })
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
      document.fonts.delete(face);
    };
  }, [src]);
  return (
    <>
      <Toolbar>
        <span className="font-mono text-fg">{name}</span>
        {size > 0 && <span className="font-mono">{formatBytes(size)}</span>}
        <DownloadButton src={src} name={name} />
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        {error ? (
          <p className="text-xs text-fg-muted">This font could not be loaded by the browser.</p>
        ) : !family ? (
          <Spinner className="size-4" />
        ) : (
          <div style={{ fontFamily: family }} className="flex flex-col gap-4 text-fg">
            {[48, 32, 24, 16, 12].map((px) => (
              <p key={px} style={{ fontSize: px }} className="leading-tight">
                The quick brown fox jumps over the lazy dog 0123456789
              </p>
            ))}
            <p style={{ fontSize: 20 }} className="break-all">
              ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz !@#$%^&*()[]{}
            </p>
          </div>
        )}
      </div>
    </>
  );
}

function HexViewer({ src, name, size }: { src: string; name: string; size: number }) {
  const [chunks, setChunks] = useState<Uint8Array[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadedBytes = chunks.reduce((n, c) => n + c.length, 0);

  useEffect(() => {
    let cancelled = false;
    fetchChunk(src, 0)
      .then((chunk) => !cancelled && setChunks([chunk]))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [src]);

  const more = () => {
    setLoading(true);
    fetchChunk(src, loadedBytes)
      .then((chunk) => setChunks((previous) => [...previous, chunk]))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  };

  const text = useMemo(() => {
    const parts: string[] = [];
    let offset = 0;
    for (const chunk of chunks) {
      parts.push(hexRows(chunk, offset));
      offset += chunk.length;
    }
    return parts.join('\n');
  }, [chunks]);

  return (
    <>
      <Toolbar>
        <FileQuestion className="size-3.5" />
        <span className="font-mono text-fg">{name}</span>
        <span>Binary file with no preview — its bytes, read-only</span>
        {size > 0 && <span className="font-mono">{formatBytes(size)}</span>}
        <DownloadButton src={src} name={name} />
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? (
          <p className="p-4 text-xs text-danger">{error}</p>
        ) : (
          <pre
            aria-label="Hex dump"
            className="px-4 py-3 font-mono text-xs leading-5 whitespace-pre text-fg-muted"
          >
            {text}
          </pre>
        )}
        <div className="flex items-center gap-2 px-4 pb-4 text-2xs text-fg-subtle">
          {loading && <Spinner className="size-3" />}
          {!loading && !error && loadedBytes < size && (
            <>
              Showing the first {formatBytes(loadedBytes)} of {formatBytes(size)}.
              <Button size="xs" variant="outline" onClick={more}>
                Show more
              </Button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
