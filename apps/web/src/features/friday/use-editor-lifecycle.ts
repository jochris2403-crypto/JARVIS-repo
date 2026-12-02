import { useEffect } from 'react';
import { useEdithStore } from '../edith/edith-store';
import { hasUnsavedChanges, useFridayStore } from './friday-store';

/** Commands that rewrite files (checkout, pull, reset…) bump E.D.I.T.H.'s version; so does coming back to the window. */
export function useDiskSync() {
  const version = useEdithStore((s) => s.version);
  useEffect(() => {
    void useFridayStore.getState().checkDisk();
    void useFridayStore.getState().loadFiles(true);
  }, [version]);
  useEffect(() => {
    const onFocus = () => void useFridayStore.getState().checkDisk();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
}

export function useUnsavedGuard() {
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedChanges()) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);
}
