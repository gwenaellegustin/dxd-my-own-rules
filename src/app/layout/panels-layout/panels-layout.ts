import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { TranscriptService } from '../../core/services/transcript.service';
import { TranscriptPanel } from '../transcript-panel/transcript-panel';
import { isDesktop } from '../../core/utils/breakpoints';

/**
 * Page layout shared by the worksheet and invoice pages:
 * left side panel (projected with the `sidebar` attribute) | work area (other content) |
 * transcript panel (common to the whole app).
 *
 * The page binds its side panel to the layout state through a template reference:
 *   <app-panels-layout #layout>
 *     <app-vehicle-sidebar sidebar [open]="layout.sidebarOpen()" (openChange)="layout.sidebarOpen.set($event)" />
 *     …work area content…
 *   </app-panels-layout>
 *
 * A panel opening or closing: the work area takes its new width at once, and its content slides
 * from where it was to where it goes, with the panel (no jump when the panel is gone).
 */
@Component({
  selector: 'app-panels-layout',
  imports: [TranscriptPanel],
  templateUrl: './panels-layout.html',
  styleUrl: './panels-layout.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.no-transcript]': '!withTranscript()',
    '[class.no-sidebar]': '!withSidebar()',
    // Read here: the binding runs also while no panel is open (see overlayOpening)
    '[class.overlay-opening]': 'overlayOpening()',
  },
})
export class PanelsLayout {
  protected readonly transcript = inject(TranscriptService);

  /** The transcript panel on the right (not on every page) */
  readonly withTranscript = input(true);
  /** The side panel on the left (a page without a list, e.g. the shopping list, has none) */
  readonly withSidebar = input(true);

  /** Below the desktop width the side panels overlay the work area */
  private readonly isDesktop = isDesktop;
  readonly sidebarOpen = signal(this.isDesktop());
  /** Shared by every page (see TranscriptService.open) */
  readonly transcriptOpen = this.transcript.open;

  /** A panel was just opened over the work area (not shown open with the page): the backdrop fades in */
  protected readonly overlayOpening = linkedSignal<boolean, boolean>({
    source: computed(() => this.sidebarOpen() || this.transcriptOpen()),
    computation: (open, previous) => open && !!previous && !previous.source,
  });

  private readonly workArea = viewChild.required<ElementRef<HTMLElement>>('workArea');

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const area = this.workArea().nativeElement;
      // Where the content of each element in the work area starts, as laid out (not as moving)
      const starts = new WeakMap<Element, number>();
      const record = () => {
        for (const child of Array.from(area.children)) starts.set(child, contentStart(child as HTMLElement));
      };
      let panels = this.panels();
      record();
      // The work area resized: if a panel opened / closed, its content slides from where it was
      const observer = new ResizeObserver(() => {
        const now = this.panels();
        if (now.key !== panels.key && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          // As the panel: it slides out (closing) or in (opening)
          const [duration, easing] = cssTransition(now.count < panels.count ? '--transition-panel-out' : '--transition-panel');
          for (const child of Array.from(area.children)) {
            const before = starts.get(child);
            const shift = before === undefined ? 0 : before - contentStart(child as HTMLElement);
            if (Math.abs(shift) > 1) {
              child.animate([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], { duration, easing });
            }
          }
        }
        panels = now;
        record();
      });
      observer.observe(area);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  /** Which panels are open */
  private panels(): { key: string; count: number } {
    const open = [this.withSidebar() && this.sidebarOpen(), this.withTranscript() && this.transcriptOpen()];
    return { key: open.join(), count: open.filter(Boolean).length };
  }

  /** After choosing an item in the side panel: on small screens the panel covers the content */
  closeSidebarOnSmallScreens(): void {
    if (!this.isDesktop()) this.sidebarOpen.set(false);
  }

  protected closeOverlays(): void {
    this.sidebarOpen.set(false);
    this.transcriptOpen.set(false);
  }
}

/** Left of the content box of an element, in the layout (transforms left out) */
function contentStart(element: HTMLElement): number {
  return element.offsetLeft + element.clientLeft + (parseFloat(getComputedStyle(element).paddingLeft) || 0);
}

/** "200ms ease-out" (a transition token) as a duration in ms and an easing */
function cssTransition(token: string): [number, string] {
  const [time = '200ms', ...easing] = getComputedStyle(document.documentElement).getPropertyValue(token).trim().split(/\s+/);
  const ms = time.endsWith('ms') ? parseFloat(time) : parseFloat(time) * 1000;
  return [ms || 200, easing.join(' ') || 'ease'];
}
