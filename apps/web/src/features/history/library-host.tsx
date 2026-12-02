import { useEffect } from 'react';
import { SaveQueryDialog } from '@/features/saved/save-query-dialog';
import { HistoryDialog } from './history-dialog';
import { installHistoryRecorder } from './recorder';

/**
 * App-wide pieces of query history and saved queries: records Query Builder runs,
 * and hosts the History and Save dialogs so any screen can open them.
 */
export function QueryLibraryHost() {
  useEffect(() => installHistoryRecorder(), []);
  return (
    <>
      <HistoryDialog />
      <SaveQueryDialog />
    </>
  );
}
