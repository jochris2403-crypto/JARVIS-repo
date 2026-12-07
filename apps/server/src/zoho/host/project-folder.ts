import fs from 'node:fs';
import path from 'node:path';

/**
 * The Zoho Services extension clones new projects into one fixed folder
 * (`~/VsCode-ZohoServices`, its `ZS_WORKSPACE_DIR`) and deploys them into its
 * `deployment` folder (`DEFAULT_DEPLOYMENT_FOLDER`). In F.R.I.D.A.Y. both follow the folder
 * selected in the editor, as they would the folder open in VS Code: the project goes to
 * `<folder>/<project>` and its deployment to `<folder>/deployment/<project>`. The extension
 * reads these values each time it uses them, so they are replaced by getters on the
 * extension's own constants module. Projects already set up keep the deployment path
 * saved in their configuration.
 *
 * Returns the extension's own folder, or null when this version of the extension has no
 * such constants (nothing is changed then).
 */
export function redirectProjectFolder(
  outDir: string,
  load: (file: string) => unknown,
  current: () => string | null,
): string | null {
  const file = path.join(outDir, 'utils', 'constant_util.js');
  if (!fs.existsSync(file)) return null;
  const constants = load(file) as Record<string, unknown> | null;
  if (!constants || typeof constants.ZS_WORKSPACE_DIR !== 'string') return null;
  const redirect = (key: string, value: (folder: string) => string) => {
    const original = constants[key];
    const descriptor = Object.getOwnPropertyDescriptor(constants, key);
    if (typeof original !== 'string' || !descriptor?.configurable) return false;
    Object.defineProperty(constants, key, {
      configurable: true,
      enumerable: true,
      get: () => {
        const folder = current();
        return folder ? value(folder) : original;
      },
    });
    return true;
  };
  const original = constants.ZS_WORKSPACE_DIR;
  if (!redirect('ZS_WORKSPACE_DIR', (folder) => folder)) return null;
  redirect('DEFAULT_DEPLOYMENT_FOLDER', (folder) => path.join(folder, 'deployment'));
  return original;
}
