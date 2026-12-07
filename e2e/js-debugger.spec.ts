import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// F.R.I.D.A.Y.'s JavaScript debugger, with Zoho Services off: a breakpoint from the
// gutter key (F9), Debug in Run and Debug, the paused line, Variables, a watch, a step,
// Continue, and the program's output in the Debug Console.

// Sessions are the server's (every page shows them all), so these run one at a time.
test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 10_000 });

const SCRIPT = `function add(a, b) {
  const sum = a + b;
  return sum;
}
let total = 0;
for (let i = 1; i <= 3; i++) {
  total = add(total, i);
}
console.log('total is', total);
`;

test('debugs a Node.js script: breakpoint, variables, watch, step, output', async ({ page }) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'js-debug-')));
  fs.writeFileSync(path.join(dir, 'main.js'), SCRIPT);
  const added = await page.request.post('/api/git/repos', { data: { path: dir } });
  expect(added.status(), await added.text()).toBeLessThan(300);
  const repo = (await added.json()) as { id: string };
  try {
    await page.addInitScript((id) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(
        'stark.edith',
        JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: id } }),
      );
    }, repo.id);
    await page.goto('/friday/explorer');
    const tree = page.getByRole('tree', { name: 'Files' });
    await tree.getByRole('button', { name: 'main.js', exact: true }).click();
    const editor = page.getByTestId('friday-editor');
    const content = editor.locator('.cm-content');
    await expect(content).toContainText('const sum = a + b;');

    // A breakpoint on line 2 (F9 at the cursor).
    await content.locator('.cm-line').nth(1).click();
    await page.keyboard.press('F9');
    await expect(editor.locator('.cm-zoho-bp')).toHaveCount(1);

    await page.goto('/friday/debug');
    const panel = page.getByRole('region', { name: 'Start debugging' });
    await panel.getByRole('button', { name: /Debug main\.js/ }).click();

    // Paused on line 2, with the arrow and the yellow line.
    await expect(page.getByText('paused on breakpoint', { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(editor.locator('.cm-zoho-stopped')).toContainText('const sum = a + b;');
    const variables = page.getByRole('list', { name: 'Variables' });
    await expect(variables.getByText(/^b$/)).toBeVisible();
    await expect(variables).toContainText(': 1');

    // A reload while paused: the tab still owns the session, shows the line and steps.
    await page.reload();
    await expect(editor.locator('.cm-zoho-stopped')).toContainText('const sum = a + b;', {
      timeout: 15_000,
    });
    await expect(variables).toContainText(': 1');

    // A watch, evaluated in the paused frame.
    await page.getByRole('button', { name: 'Add expression' }).click();
    await page.getByRole('textbox', { name: 'Expression to watch' }).fill('a + b * 100');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('list', { name: 'Watch expressions' })).toContainText(': 100');

    // Step over: line 3.
    await page.keyboard.press('F10');
    await expect(editor.locator('.cm-zoho-stopped')).toContainText('return sum;');

    // Remove the breakpoint and run to the end.
    await page.getByRole('button', { name: 'Remove the breakpoint' }).click({ force: true });
    await page.getByRole('button', { name: 'Continue (F5)' }).click();
    // The reload put the output panel back on its last tab.
    await page.getByRole('tab', { name: 'Debug Console' }).click();
    await expect(page.getByLabel('Debug Console output')).toContainText('total is 6', {
      timeout: 20_000,
    });
    await expect(page.getByLabel('Debug Console output')).toContainText('exited with code 0');
  } finally {
    await page.request.delete(`/api/git/repos/${repo.id}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const NESTED = `function add(a, b) {
  const sum = a + b;
  return sum;
}
function run() {
  let total = 0;
  for (let i = 1; i <= 3; i++) {
    total = add(total, i);
  }
  return total;
}
console.log('total is', run());
`;

test('a conditional breakpoint from the gutter, a value on hover, Drop to Frame', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'js-debug-')));
  fs.writeFileSync(path.join(dir, 'nested.js'), NESTED);
  const added = await page.request.post('/api/git/repos', { data: { path: dir } });
  const repo = (await added.json()) as { id: string };
  try {
    await page.addInitScript((id) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(
        'stark.edith',
        JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: id } }),
      );
    }, repo.id);
    await page.goto('/friday/explorer');
    await page
      .getByRole('tree', { name: 'Files' })
      .getByRole('button', { name: 'nested.js', exact: true })
      .click();
    const editor = page.getByTestId('friday-editor');
    await expect(editor.locator('.cm-content')).toContainText('const sum = a + b;');

    // Right-click the gutter of line 2: a breakpoint that stops only when b is 3.
    const gutter = editor.locator('.cm-zoho-bp-gutter .cm-gutterElement');
    const line2 = editor.locator('.cm-line').nth(1);
    const box = (await line2.boundingBox())!;
    const g = (await gutter.last().boundingBox())!;
    await page.mouse.click(g.x + g.width / 2, box.y + box.height / 2, { button: 'right' });
    const dialog = page.getByRole('dialog', { name: 'Breakpoint at nested.js:2' });
    await dialog.getByLabel('Stop only when (expression is true)').fill('b === 3');
    await dialog.getByRole('button', { name: 'Add' }).click();
    await expect(editor.locator('.cm-zoho-bp-conditional')).toHaveCount(1);

    await page.goto('/friday/debug');
    await page.getByRole('button', { name: /Debug nested\.js/ }).click();
    await expect(page.getByText('paused on breakpoint', { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    const variables = page.getByRole('list', { name: 'Variables' });
    await expect(variables).toContainText(': 3');

    // Hovering `a` shows its value (1 + 2 so far).
    // `a` is not an element of its own: hover where the text puts it.
    const at = await editor
      .locator('.cm-line')
      .nth(1)
      .evaluate((line) => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = (n.textContent ?? '').search(/\ba\b/);
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        return null;
      });
    expect(at).not.toBeNull();
    await page.mouse.move(at!.x, at!.y);
    await expect(page.locator('.cm-debug-hover')).toHaveText('a = 3');

    await page.screenshot({ path: 'test-results/js-debugger-paused.png' });

    // Drop to Frame on run(): it starts again, paused at its first line.
    const frames = page.getByRole('list', { name: 'Main Thread frames' });
    await frames.getByRole('button', { name: /^run/ }).hover();
    await page.getByRole('button', { name: 'Drop to frame run' }).click();
    await expect(editor.locator('.cm-zoho-stopped')).toContainText('let total = 0;');

    await page.getByRole('button', { name: 'Stop (⇧F5)' }).click();
    await expect(page.getByText('Nothing is being debugged.')).toBeVisible({ timeout: 15_000 });
  } finally {
    await page.request.delete(`/api/git/repos/${repo.id}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
