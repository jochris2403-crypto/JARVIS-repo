import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// Editor features: change markers and peek, inline blame, bookmarks, compare, outline,
// breadcrumbs, sticky scroll, recent files, reopen tab, Markdown preview and Zen mode.

const SHOTS = process.env.FRIDAY_SHOTS_DIR;

const APP = `export class Greeter {
  private name: string;

  constructor(name: string) {
    this.name = name;
  }

  greet(): string {
    return 'Hello, ' + this.name;
  }

${Array.from({ length: 40 }, (_, i) => `  helper${i}(): number {\n    return ${i};\n  }\n`).join('\n')}
  farewell(): string {
    // TODO: say goodbye properly
    return 'Bye, ' + this.name;
  }
}
`;

const README = `# Demo project

Some **bold** words and a list:

- one
- two
`;

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-features-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'user.name', 'E2E Tester');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/app.ts'), APP);
  fs.writeFileSync(path.join(dir, 'README.md'), README);
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'plain notes\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Initial commit');
  return dir;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  // Let dialogs finish fading in first.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        // Spinners and the caret repeat forever.
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  await page.screenshot({ path: path.join(SHOTS, `friday-${name}.png`) });
}

async function openRepo(page: Page, dir: string) {
  // Other specs share the server: add this folder (idempotent) and make it the active one.
  const added = await page.request.post('/api/git/repos', { data: { path: dir } });
  const body = (await added.json()) as { id?: string; error?: { details?: { id?: string } } };
  // 409: already in the list from an earlier test, with its id in the details.
  const id = added.status() === 409 ? body.error?.details?.id : body.id;
  expect(id, JSON.stringify(body)).toBeTruthy();
  // Before the app loads, so its own first save cannot overwrite the choice.
  await page.addInitScript((repoId) => {
    const raw = localStorage.getItem('stark.edith');
    const data = raw ? (JSON.parse(raw) as { state?: Record<string, unknown> }) : {};
    localStorage.setItem(
      'stark.edith',
      JSON.stringify({ version: 1, state: { ...data.state, activeRepoId: repoId } }),
    );
  }, id);
  await page.goto('/friday/explorer');
  await expect(page.getByRole('tree', { name: 'Files' })).toBeVisible();
  await expect(page.getByText(path.basename(dir)).first()).toBeVisible();
}

async function openFile(page: Page, name: string) {
  const tree = page.getByRole('tree', { name: 'Files' });
  if (name.includes('/')) {
    const [folder] = name.split('/');
    const item = tree.getByRole('button', { name: folder, exact: true });
    if (
      (await tree.getByRole('button', { name: name.split('/').pop(), exact: true }).count()) === 0
    ) {
      await item.click();
    }
  }
  await tree.getByRole('button', { name: name.split('/').pop(), exact: true }).click();
  await expect(page.getByRole('tab', { name: name.split('/').pop() })).toHaveAttribute(
    'aria-selected',
    'true',
  );
}

const editor = (page: Page) => page.getByTestId('friday-editor');

/** Puts the cursor at the start of a 1-based line (Ctrl+L / ⌘L opens "go to line"). */
async function gotoLine(page: Page, line: number) {
  await editor(page).locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+Home');
  for (let i = 1; i < line; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
}

test.describe('editor features', () => {
  test.describe.configure({ mode: 'serial' });
  let dir: string;
  test.beforeAll(() => {
    dir = makeRepo();
  });
  test.afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('change markers, peek and revert, compare with HEAD, blame', async ({ page }) => {
    await openRepo(page, dir);
    await openFile(page, 'src/app.ts');
    await expect(page.getByRole('navigation', { name: 'Breadcrumbs' })).toContainText('app.ts');

    // Inline blame on the cursor line, from the commit.
    await gotoLine(page, 9);
    await expect(editor(page).locator('.cm-inline-blame')).toContainText('E2E Tester');
    await expect(page.getByRole('navigation', { name: 'Breadcrumbs' })).toContainText('greet');

    // Edit line 9: a "modified" marker appears.
    await page.keyboard.press('End');
    await page.keyboard.type(' // edited');
    await expect(editor(page).locator('.cm-git-modify')).toHaveCount(1);
    await expect(editor(page).locator('.cm-inline-blame')).toContainText('uncommitted');
    await shot(page, 'gutter-blame');

    // Peek at it (Ctrl+Alt+G), then revert from the peek.
    await page.keyboard.press('Control+Alt+KeyG');
    const peek = editor(page).getByLabel('Change since HEAD');
    await expect(peek).toBeVisible();
    await expect(peek).toContainText("return 'Hello, ' + this.name;");
    await shot(page, 'peek');
    await peek.getByRole('button', { name: 'Revert' }).click();
    await expect(editor(page).locator('.cm-git-modify')).toHaveCount(0);

    // Add a line and compare with HEAD.
    await gotoLine(page, 2);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('// a brand new line');
    await expect(editor(page).locator('.cm-git-add')).toHaveCount(1);
    await page.keyboard.press('Control+Alt+KeyD');
    const compare = page.getByRole('dialog', { name: /Compare app\.ts/ });
    await expect(compare).toBeVisible();
    await expect(compare.getByRole('table', { name: 'Differences' })).toContainText(
      'a brand new line',
    );
    await expect(compare).toContainText('+1');
    await shot(page, 'compare');
    await compare.getByRole('button', { name: 'Use the HEAD version' }).click();
    await expect(compare).toBeHidden();
    await expect(editor(page).locator('.cm-git-add')).toHaveCount(0);

    // The editor menu turns blame off.
    await page.getByRole('button', { name: 'Editor features' }).click();
    await page.getByRole('menuitemcheckbox', { name: /Inline blame/ }).click();
    await page.keyboard.press('Escape');
    await expect(editor(page).locator('.cm-inline-blame')).toHaveCount(0);
    await page.keyboard.press('Alt+Shift+KeyB');
    await gotoLine(page, 5);
    await expect(editor(page).locator('.cm-inline-blame')).toHaveCount(1);
  });

  test('bookmarks, outline, sticky scroll and TODOs', async ({ page }) => {
    await openRepo(page, dir);
    await openFile(page, 'src/app.ts');

    await gotoLine(page, 9);
    await page.keyboard.press('Control+Alt+KeyB');
    await gotoLine(page, 20);
    await page.keyboard.press('Control+Alt+KeyB');
    await expect(editor(page).locator('.cm-bookmark')).toHaveCount(2);
    await page.keyboard.press('Control+Alt+Period');
    await expect(page.getByLabel('Editor status')).toContainText('Ln 9,');
    await page.keyboard.press('Control+Alt+Period');
    await expect(page.getByLabel('Editor status')).toContainText('Ln 20,');

    await page.keyboard.press('Shift+F11');
    const bookmarks = page.getByRole('list', { name: 'Bookmarks' });
    await expect(bookmarks.getByRole('button', { name: /^app\.ts:9 / })).toBeVisible();
    await expect(bookmarks.getByRole('button', { name: /^app\.ts:20 / })).toBeVisible();

    // Outline with a filter, and the current symbol highlighted.
    await page.keyboard.press('Control+F12');
    const outline = page.locator('[data-ide-section="outline"]');
    await expect(outline.getByLabel('Filter outline')).toBeFocused();
    await outline.getByLabel('Filter outline').fill('farewell');
    await outline
      .getByRole('treeitem')
      .getByRole('button', { name: /farewell/ })
      .click();
    await expect(page.getByLabel('Editor status')).toContainText(/Ln 1\d\d,/);

    // Scrolled into the class: its header stays pinned.
    await expect(editor(page).locator('.cm-sticky-scroll')).toContainText('export class Greeter');

    // TODOs across the repository.
    await page.keyboard.press('Control+Shift+F12');
    const todos = page.getByRole('list', { name: 'TODOs' });
    await expect(todos).toContainText('say goodbye properly');
    await shot(page, 'explorer-sections');
  });

  test('recent files, reopen tab, Markdown preview, local history and Zen mode', async ({
    page,
  }) => {
    await openRepo(page, dir);
    await openFile(page, 'notes.txt');
    await openFile(page, 'README.md');
    await expect(editor(page).locator('.cm-content')).toContainText('Demo project');

    // Markdown: split, then preview only.
    await page.keyboard.press('ControlOrMeta+Shift+KeyV');
    const preview = page.getByLabel('Markdown preview');
    await expect(preview.getByRole('heading', { name: 'Demo project' })).toBeVisible();
    await editor(page).locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('- three');
    await expect(preview).toContainText('three');
    await shot(page, 'markdown');

    // Save makes a local-history copy, shown in the timeline.
    await page.keyboard.press('ControlOrMeta+KeyS');
    await expect(page.getByLabel('Editor status')).not.toContainText('unsaved');
    await page.keyboard.press('Alt+Shift+KeyH');
    const timeline = page.getByRole('list', { name: 'Timeline' });
    await expect(timeline.getByRole('button', { name: /Saved/ })).toBeVisible();
    await expect(timeline.getByRole('button', { name: /Initial commit/ })).toBeVisible();
    await timeline.getByRole('button', { name: /Initial commit/ }).click();
    const compare = page.getByRole('dialog', { name: /Compare README\.md/ });
    await expect(compare).toContainText('three');
    await compare.getByRole('button', { name: 'Close' }).first().click();

    // Recent files: the previous file is offered first.
    await editor(page).locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+KeyE');
    const recent = page.getByRole('dialog', { name: 'Recent files' });
    await expect(recent.getByRole('option').first()).toContainText('notes.txt');
    await shot(page, 'recent');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { name: 'notes.txt' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Close it and bring it back.
    await page.getByRole('button', { name: 'Close notes.txt' }).click();
    await expect(page.getByRole('tab', { name: 'notes.txt' })).toHaveCount(0);
    await page.keyboard.press('Alt+Shift+KeyT');
    await expect(page.getByRole('tab', { name: 'notes.txt' })).toBeVisible();

    // Zen mode hides everything but the editor.
    await page.keyboard.press('Control+Alt+KeyZ');
    await expect(page.locator('[data-zen]')).toBeVisible();
    // The explorer is still there, but covered: the point where it was shows the editor layer.
    const covered = await page.evaluate(
      () => document.elementFromPoint(60, 450)?.closest('[data-zen]') !== null,
    );
    expect(covered).toBe(true);
    await shot(page, 'zen');
    await page.getByRole('button', { name: /Exit Zen/ }).click();
    await expect(page.locator('[data-zen]')).toHaveCount(0);

    // Everything is in the command palette too.
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByPlaceholder('Search views and commands…').fill('compare with HEAD');
    await expect(page.getByRole('option', { name: /Compare with HEAD/ })).toBeVisible();
    await shot(page, 'palette');
    await page.keyboard.press('Escape');

    // Every feature's keys are listed in Settings.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Editor shortcuts' }).click();
    await expect(settings.getByRole('region', { name: 'View shortcuts' })).toContainText(
      'Zen mode',
    );
    await expect(settings.getByRole('region', { name: 'Git shortcuts' })).toContainText(
      'Compare the file with HEAD',
    );
    await shot(page, 'settings');
  });
});
