import { useEffect } from 'react';
import { languageCompartment, loadLanguage } from '../editor/setup';
import { reconfigureStates, saveViewBuffer } from '../friday-store';
import { addonsCompartment, buildAddons, setCurrentAddons } from './addons';
import { settingsOf, useExtensionsStore } from './extensions-store';
import { JSP_FILES } from './registry';

let generation = 0;

/** Keeps every open editor in step with the enabled extensions, as they are switched on and off. */
export function useExtensionRuntime(): void {
  const enabled = useExtensionsStore((s) => s.enabled);
  const settings = useExtensionsStore((s) => s.settings);

  useEffect(() => {
    const mine = ++generation;
    void buildAddons(enabled, {
      settings: (id) => settingsOf(id, settings),
      save: saveViewBuffer,
    }).then((ext) => {
      // A later toggle won the race: its result applies, not this one.
      if (mine !== generation) return;
      setCurrentAddons(ext);
      reconfigureStates(() => [addonsCompartment.reconfigure(ext)]);
    });
  }, [enabled, settings]);

  const jsp = enabled.includes('jsp-language');
  useEffect(() => {
    // Open JSP pages switch between plain text and highlighting.
    reconfigureStates((id) => {
      const path = id.slice(id.lastIndexOf('\n') + 1);
      if (!JSP_FILES.test(path)) return null;
      void loadLanguage(path).then((lang) =>
        reconfigureStates((other) =>
          other === id ? [languageCompartment.reconfigure(lang ?? [])] : null,
        ),
      );
      return null;
    });
  }, [jsp]);
}
