import { Drawer as DrawerPrimitive } from 'vaul';
import { cn } from '@/lib/utils';

// Bottom-sheet drawer (vaul) — Player's "other live games", the account sheet,
// etc. Native-feeling swipe-to-dismiss, styled to the app's surfaces/tokens.
// Pass `direction="right"` to Drawer and `side="right"` to DrawerContent for
// the same content as a right-hand panel on desktop.

export function Drawer(props: React.ComponentProps<typeof DrawerPrimitive.Root>) {
  return <DrawerPrimitive.Root shouldScaleBackground {...props} />;
}

export const DrawerTrigger = DrawerPrimitive.Trigger;
export const DrawerClose = DrawerPrimitive.Close;

export function DrawerContent({
  className,
  children,
  side = 'bottom',
  ...props
}: React.ComponentProps<typeof DrawerPrimitive.Content> & { side?: 'bottom' | 'right' }) {
  return (
    <DrawerPrimitive.Portal>
      <DrawerPrimitive.Overlay className="fixed inset-0 z-40 bg-black/60" />
      <DrawerPrimitive.Content
        className={cn(
          'fixed z-50 flex flex-col border-border bg-surface outline-none',
          side === 'bottom'
            ? 'inset-x-0 bottom-0 mt-24 max-h-[88dvh] rounded-t-2xl border-t pb-[env(safe-area-inset-bottom,0px)]'
            : 'inset-y-0 right-0 w-[380px] max-w-full border-l pt-[env(safe-area-inset-top,0px)]',
          className,
        )}
        {...props}
      >
        {side === 'bottom' && <div className="mx-auto mt-3 h-1.5 w-10 shrink-0 rounded-full bg-border-strong" aria-hidden="true" />}
        {children}
      </DrawerPrimitive.Content>
    </DrawerPrimitive.Portal>
  );
}

export function DrawerHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-5 pt-4 pb-2', className)} {...props} />;
}

export function DrawerTitle({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Title>) {
  return <DrawerPrimitive.Title className={cn('font-display text-lg font-bold', className)} {...props} />;
}

export function DrawerDescription({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Description>) {
  return <DrawerPrimitive.Description className={cn('text-sm text-muted', className)} {...props} />;
}
