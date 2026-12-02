import { Compartment, type Extension } from '@codemirror/state';
import type { AddonContext } from './addons-impl';
import { EXTENSIONS } from './registry';

/** Editor add-ons (bracket colours, minimap, Vim…) live here, swapped as they are turned on and off. */
export const addonsCompartment = new Compartment();

let current: Extension = [];
/** What new editor states start with. */
export const currentAddons = (): Extension => current;

const ADDON_IDS = new Set(
  EXTENSIONS.filter((e) => e.category === 'Editor' || e.category === 'AI').map((e) => e.id),
);

export const setCurrentAddons = (ext: Extension) => {
  current = ext;
};

/** Loads the enabled add-ons (their code arrives with the first one). */
export async function buildAddons(
  enabled: readonly string[],
  ctx: AddonContext,
): Promise<Extension> {
  const ids = enabled.filter((id) => ADDON_IDS.has(id));
  if (!ids.length) return [];
  const { addonExtension } = await import('./addons-impl');
  return Promise.all(ids.map((id) => addonExtension(id, ctx)));
}
