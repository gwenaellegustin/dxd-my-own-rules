import { DestroyRef, ElementRef, effect, inject, untracked } from '@angular/core';
import { FluidLinkService, LinkEnd } from '../../core/services/fluid-link.service';
import { isDesktop } from '../../core/utils/breakpoints';

const KEY = 'card';

export interface CardLinkOptions {
  /** The card shown (its id): joined again when it changes */
  shown: () => unknown;
  /** The side panel is open */
  open: () => boolean;
  /** What the card opens, once rendered (joined again when it changes) */
  target: () => LinkEnd | undefined;
  /**
   * The target is a band (one cell wide): a card lower than its end is joined to it all the same,
   * the link going under it and up into it (LinkOptions.elbow)
   */
  elbow?: boolean;
}

export interface CardLink {
  /** Joins the card shown again (a card clicked, even the one already shown) */
  join: () => void;
  /** The side panel slides out: the link goes with it, into the card, to the left */
  letGo: () => void;
}

/**
 * The card shown in the side panel (VehicleSidebar) joined to what it opens (the band of the
 * worksheet, the client details, the invoice) by a fluid link (FluidLinkService), which follows
 * them when the panel or the page scrolls. Joined when the card shown, the panel or the target
 * change. Desktop only: below, the open panel covers the work area. To be called in an injection
 * context (a field or the constructor of the page)
 */
export function cardLink({ shown, open, target, elbow = false }: CardLinkOptions): CardLink {
  const links = inject(FluidLinkService);
  const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  const join = (): void => {
    // Panel closed: the link goes with it at once, in the same update (nothing left in the middle)
    if (!open() || !isDesktop()) {
      links.disconnect(KEY, { now: true });
      return;
    }
    // Once rendered (the card shown, the target)
    requestAnimationFrame(() => {
      const card = host.querySelector<HTMLElement>('.side-card--selected');
      const end = target();
      if (!card || !end || !open()) {
        links.disconnect(KEY);
        return;
      }
      // Over the border of the card (grey like the link): no light seam along its round corners
      links.connect(KEY, { element: card, overlap: 1 }, end, { follow: true, elbow });
    });
  };

  effect(() => {
    void [shown(), open(), target()];
    untracked(join);
  });
  inject(DestroyRef).onDestroy(() => links.disconnect(KEY, { now: true }));

  return { join, letGo: () => links.disconnect(KEY, { toward: 'left' }) };
}
