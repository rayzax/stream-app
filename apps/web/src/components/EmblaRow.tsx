import useEmblaCarousel from 'embla-carousel-react';
import type { ReactNode } from 'react';

/**
 * Horizontal snap-scrolling row (league sections, poster rails). Headless —
 * Embla only manages scroll/snap behavior; all styling is ours. Touch-first,
 * no arrows on mobile (native swipe). Children size themselves (e.g. ~85vw
 * cards on phones so the next one peeks).
 */
export default function EmblaRow({ children, className }: { children: ReactNode; className?: string }) {
  const [emblaRef] = useEmblaCarousel({ dragFree: true, containScroll: 'trimSnaps', align: 'start' });

  return (
    <div ref={emblaRef} className={`embla-row overflow-hidden ${className ?? ''}`}>
      <div className="flex gap-3 touch-pan-y md:gap-4">{children}</div>
    </div>
  );
}
