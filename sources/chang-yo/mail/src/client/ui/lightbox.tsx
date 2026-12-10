import * as Viewer from '@ramka/react/lightbox';
import { X, ZoomIn, ZoomOut } from 'lucide-react';
import { useRef, useState } from 'react';
import { create } from 'zustand';
import { Button } from './button';

type ImageRequest = {
  src?: string;
  alt: string;
  failed?: boolean;
  opener: HTMLElement | null;
};

const useLightboxStore = create<{ image: ImageRequest | null }>(() => ({ image: null }));

function openLightbox(source: string | (() => Promise<string>), alt = '') {
  const image: ImageRequest = {
    alt,
    src: typeof source === 'string' ? source : undefined,
    opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
  };
  useLightboxStore.setState({ image });
  if (typeof source === 'function') {
    const settle = (result: Partial<ImageRequest>) => {
      if (useLightboxStore.getState().image === image)
        useLightboxStore.setState({ image: { ...image, ...result } });
    };
    void source().then(
      (src) => settle({ src }),
      () => settle({ failed: true }),
    );
  }
}

function closeLightbox() {
  const opener = useLightboxStore.getState().image?.opener;
  useLightboxStore.setState({ image: null });
  if (opener?.isConnected) opener.focus({ preventScroll: true });
}

function Notice({ children }: { children: string }) {
  return <output className="rounded-card bg-surface p-3 text-ink">{children}</output>;
}

function ImageSurface({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  const zoomed = useRef(false);
  if (failed) return <Notice>图片加载失败</Notice>;
  return (
    <Viewer.Item aria-label={alt || '图片'} index={0} itemId="image" className="size-full">
      <Viewer.Zoom
        scrollToZoom
        onZoomChange={(zoom) => {
          zoomed.current = zoom > 1;
        }}
        onClick={(event) => {
          if (!zoomed.current && event.target instanceof Element && !event.target.closest('img'))
            closeLightbox();
        }}
      >
        <img
          alt={alt}
          src={src}
          draggable={false}
          onError={() => setFailed(true)}
          className="max-h-full max-w-full rounded-card object-contain shadow-overlay"
        />
      </Viewer.Zoom>
    </Viewer.Item>
  );
}

function Lightbox() {
  const image = useLightboxStore((state) => state.image);
  return (
    <Viewer.Root
      open={image !== null}
      onOpenChange={(open) => {
        if (!open) closeLightbox();
      }}
      viewTransition={false}
    >
      <Viewer.Portal className="relative z-overlay">
        <Viewer.Backdrop className="fixed inset-0 bg-media/80" />
        <Viewer.Content
          aria-label="图片查看"
          data-slot="lightbox"
          pullToClose={false}
          className="fixed inset-0 grid place-items-center overflow-hidden p-6 outline-none"
        >
          {image &&
            (image.src ? (
              <ImageSurface key={image.src} src={image.src} alt={image.alt} />
            ) : (
              <Notice>{image.failed ? '原图读取失败' : '正在读取原图…'}</Notice>
            ))}
          <div className="absolute top-3 right-3 flex gap-1 rounded-card border border-line bg-surface/90 p-1 shadow-overlay backdrop-blur-md dark:bg-field/90">
            <Viewer.ZoomOut
              render={
                <Button
                  className="text-ink-2 hover:text-ink"
                  size="icon-md"
                  variant="ghost"
                  aria-label="缩小"
                  title="缩小"
                />
              }
            >
              <ZoomOut />
            </Viewer.ZoomOut>
            <Viewer.ZoomIn
              render={
                <Button
                  className="text-ink-2 hover:text-ink"
                  size="icon-md"
                  variant="ghost"
                  aria-label="放大"
                  title="放大"
                />
              }
            >
              <ZoomIn />
            </Viewer.ZoomIn>
            <Viewer.Close
              render={
                <Button
                  className="text-ink-2 hover:text-ink"
                  size="icon-md"
                  variant="ghost"
                  aria-label="关闭图片"
                  title="关闭图片"
                />
              }
            >
              <X />
            </Viewer.Close>
          </div>
        </Viewer.Content>
      </Viewer.Portal>
    </Viewer.Root>
  );
}

export { Lightbox, openLightbox };
