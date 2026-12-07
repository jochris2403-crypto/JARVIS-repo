import { useEffect } from 'react';
import { useQueryStore } from '@/stores/query-store';

/**
 * Runs Live mode while the Workshop's Build mode is on screen: re-runs the last query every
 * interval, one run at a time (the next waits for the previous to finish), paused while
 * the browser tab is hidden. Leaving the workspace stops it; Live stays switched on and
 * resumes on return.
 */
export function useLivePolling(): void {
  const enabled = useQueryStore((s) => s.live.enabled);
  const intervalMs = useQueryStore((s) => s.live.intervalMs);
  const hasResult = useQueryStore((s) => s.run.status === 'success');

  useEffect(() => {
    if (!enabled || !hasResult) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
    };
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === 'hidden') return; // resumed by visibilitychange
      await useQueryStore.getState().poll();
      schedule();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        clearTimeout(timer);
        useQueryStore.getState().stopPolling();
      } else {
        // Back on the tab: refresh at once, then carry on.
        clearTimeout(timer);
        void tick();
      }
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      useQueryStore.getState().stopPolling();
    };
  }, [enabled, intervalMs, hasResult]);
}
