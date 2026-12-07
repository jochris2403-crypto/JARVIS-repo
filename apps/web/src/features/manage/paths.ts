import { structurePath } from '@/features/structure/paths';

/** Table hand-offs to Schematics, which opens the table and its dialogs from the URL. */
export const structurePaths = {
  create: () => structurePath(null, 'create'),
  open: (table: string) => structurePath(table),
  rename: (table: string) => structurePath(table, 'rename'),
  drop: (table: string) => structurePath(table, 'drop'),
};
