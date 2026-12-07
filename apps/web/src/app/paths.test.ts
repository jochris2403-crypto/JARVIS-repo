import { describe, expect, it } from 'vitest';
import { dataPath } from '@/features/data/paths';
import { structurePath } from '@/features/structure/paths';
import { legacyWorkspaceRedirect } from './paths';

const decoded = (path: string) => decodeURIComponent(path);

describe('links to the merged tabs', () => {
  it('sends old Data Explorer links to the Workshop in Browse mode, filters kept', () => {
    expect(decoded(legacyWorkspaceRedirect('/data', '?table=orders&where=[]'))).toBe(
      '/query?table=orders&where=[]&mode=browse',
    );
  });

  it('sends old Table Structure links to the table in Schematics, dialog kept', () => {
    expect(decoded(legacyWorkspaceRedirect('/structure', '?table=orders&action=drop'))).toBe(
      '/schema?object=table:orders&action=drop',
    );
    expect(legacyWorkspaceRedirect('/structure', '?action=create')).toBe('/schema?action=create');
    expect(legacyWorkspaceRedirect('/structure', '')).toBe('/schema');
  });

  it('sends Database Management to Schematics', () => {
    expect(legacyWorkspaceRedirect('/manage', '')).toBe('/schema');
  });

  it('builds the new links', () => {
    expect(decoded(dataPath('orders'))).toBe('/query?mode=browse&table=orders');
    expect(decoded(structurePath('orders', 'rename'))).toBe(
      '/schema?object=table:orders&action=rename',
    );
    expect(structurePath(null, 'create')).toBe('/schema?action=create');
  });
});
