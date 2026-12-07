import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { unclickable } from './helpers';

// The other modules as small panels in F.R.I.D.A.Y.: none until added from the Modules
// menu, and every panel at once still arranged (minimum sizes, folding, scrolling).

const ALL = ['side', 'edith', 'chat', 'homer', 'karen', 'terminal', 'output', 'jarvis'];

async function seed(page: Page, repoId: string, layout: Record<string, unknown> | null) {
  await page.addInitScript(
    ({ id, layout }) => {
      if (sessionStorage.getItem('e2e.seeded')) return;
      sessionStorage.setItem('e2e.seeded', '1');
      localStorage.setItem(
        'stark.edith',
        JSON.stringify({ version: 2, state: { fridayRepoId: id, edithRepoId: id } }),
      );
      if (layout) {
        localStorage.setItem('stark.friday.layout', JSON.stringify({ version: 3, state: layout }));
      } else {
        localStorage.removeItem('stark.friday.layout');
      }
    },
    { id: repoId, layout },
  );
}

/** Every open panel is on screen and at least its minimum; the editor keeps its room. */
async function expectArranged(page: Page) {
  const viewport = page.viewportSize()!;
  const editor = (await page.getByTestId('friday-editor').boundingBox())!;
  expect(editor.width).toBeGreaterThanOrEqual(240);
  expect(editor.height).toBeGreaterThanOrEqual(120);
  for (const zone of await page.locator('[data-dock-zone]').all()) {
    const z = (await zone.boundingBox())!;
    expect(z.x).toBeGreaterThanOrEqual(0);
    expect(z.y).toBeGreaterThanOrEqual(0);
    expect(z.x + z.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(z.y + z.height).toBeLessThanOrEqual(viewport.height + 1);
    const where = await zone.getAttribute('data-dock-zone');
    for (const panel of await zone.locator('[data-dock-panel]:not([data-folded])').all()) {
      const box = (await panel.boundingBox())!;
      const name = await panel.getAttribute('data-dock-panel');
      if (where === 'bottom') expect(box.width, `${name} width`).toBeGreaterThanOrEqual(200);
      else expect(box.height, `${name} height`).toBeGreaterThanOrEqual(140);
    }
  }
}

let dir: string;
let repoId: string;

test.beforeAll(async ({ request }) => {
  // The API may still be starting when this file is the first to run.
  await expect
    .poll(async () => (await request.get('/api/health')).status(), { timeout: 30_000 })
    .toBe(200);
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'module-panels-')));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello\n');
  const added = await request.post('/api/git/repos', { data: { path: dir } });
  expect(added.status(), await added.text()).toBeLessThan(300);
  repoId = ((await added.json()) as { id: string }).id;
});

test.afterAll(async ({ request }) => {
  await request.delete(`/api/git/repos/${repoId}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('no module panel by default; added and removed from the Modules menu', async ({ page }) => {
  await seed(page, repoId, null);
  await page.goto('/friday/explorer');
  await expect(page.getByRole('tree', { name: 'Files' })).toBeVisible();
  for (const id of ['edith', 'jarvis', 'homer', 'karen']) {
    await expect(page.locator(`[data-dock-panel="${id}"]`)).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Module panels' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'H.O.M.E.R.' }).click();
  // The menu stays open to add more.
  await page.getByRole('menuitemcheckbox', { name: 'K.A.R.E.N.' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-dock-panel="homer"]')).toBeVisible();
  await expect(page.locator('[data-dock-panel="karen"]')).toBeVisible();

  // Fold one: only its header stays, and the other takes the room.
  await page.getByRole('button', { name: 'Fold H.O.M.E.R.' }).click();
  await expect(page.locator('[data-dock-panel="homer"]')).toHaveAttribute('data-folded', 'true');
  await page.getByRole('button', { name: 'Unfold H.O.M.E.R.' }).click();

  await page.getByRole('button', { name: 'Hide the h.o.m.e.r.' }).click();
  await expect(page.locator('[data-dock-panel="homer"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Module panels' }).click();
  await page.getByRole('menuitem', { name: 'Hide all' }).click();
  await expect(page.locator('[data-dock-panel="karen"]')).toHaveCount(0);
});

for (const size of [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
]) {
  test(`every panel at once is arranged at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await seed(page, repoId, {
      terminalOpen: true,
      chatOpen: true,
      outputOpen: true,
      modules: { edith: true, jarvis: true, homer: true, karen: true },
    });
    await page.goto('/friday/explorer');
    for (const id of ALL) await expect(page.locator(`[data-dock-panel="${id}"]`)).toBeVisible();
    await expectArranged(page);
    await page.screenshot({ path: `test-results/module-panels-${size.width}.png` });

    // Below the editor a folded panel becomes a thin strip and the others widen.
    const bottom = page.locator('[data-dock-zone="bottom"]');
    const width = async (id: string) =>
      (await bottom.locator(`[data-dock-panel="${id}"]`).boundingBox())!.width;
    const before = { output: await width('output'), jarvis: await width('jarvis') };
    await bottom.getByRole('button', { name: 'Fold Terminal', exact: true }).click();
    await expect(bottom.locator('[data-dock-panel="terminal"]')).toHaveAttribute(
      'data-folded',
      'true',
    );
    expect(await width('terminal')).toBeLessThan(40);
    expect(await width('output')).toBeGreaterThan(before.output);
    expect(await width('jarvis')).toBeGreaterThan(before.jarvis);
    await bottom.getByRole('button', { name: 'Unfold Terminal' }).first().click();
    await expectArranged(page);
  });
}

test('every panel in one place: the zone scrolls, and folding gives room back', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seed(page, repoId, {
    terminalOpen: true,
    chatOpen: true,
    outputOpen: true,
    modules: { edith: true, jarvis: true, homer: true, karen: true },
    zones: Object.fromEntries(ALL.map((id) => [id, 'right'])),
  });
  await page.goto('/friday/explorer');
  const zone = page.locator('[data-dock-zone="right"]');
  await expect(zone.locator('[data-dock-panel]')).toHaveCount(ALL.length);
  await expectArranged(page);
  expect(await zone.evaluate((el) => el.scrollHeight > el.clientHeight), 'the zone scrolls').toBe(
    true,
  );
  for (const name of ['Chat', 'Terminal', 'Output', 'E.D.I.T.H.', 'H.O.M.E.R.', 'K.A.R.E.N.']) {
    await zone.getByRole('button', { name: `Fold ${name}`, exact: true }).click();
  }
  // Two open panels left (the side panel and V.E.R.O.N.I.C.A.): they fit again.
  expect(await zone.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await expectArranged(page);
  await page.screenshot({ path: 'test-results/module-panels-one-zone.png' });
});

test('every control is clickable with every panel open, down to 1024 wide', async ({ page }) => {
  await seed(page, repoId, {
    terminalOpen: true,
    chatOpen: true,
    outputOpen: true,
    modules: { edith: true, jarvis: true, homer: true, karen: true },
  });
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1024, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/friday/explorer');
    await expect(page.locator('[data-dock-panel="jarvis"]')).toBeVisible();
    // Let lazy panels and fonts settle.
    await expect(page.getByRole('button', { name: 'Clear the output' })).toBeVisible();
    expect(await unclickable(page), `${size.width}×${size.height}`).toEqual([]);
  }
});

test('the drop targets never stay over the panels after a drag', async ({ page }) => {
  await seed(page, repoId, { modules: { homer: true } });
  await page.goto('/friday/explorer');
  const header = page.locator('[data-dock-panel="homer"] header');
  await expect(header).toBeVisible();
  const targets = page.locator('[data-drop-zone]');

  // A drag over at once (a wobble while clicking a header button).
  await header.evaluate((el) => {
    const dataTransfer = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
  });
  await page.waitForTimeout(200);
  await expect(targets).toHaveCount(0);
  await page.getByRole('button', { name: 'Fold H.O.M.E.R.' }).click();
  await page.getByRole('button', { name: 'Unfold H.O.M.E.R.' }).click();

  // Escape puts away the targets of a drag that never ended.
  await header.evaluate((el) =>
    el.dispatchEvent(
      new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }),
    ),
  );
  await expect(targets).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(targets).toHaveCount(0);

  // A real drag still moves the panel: H.O.M.E.R. to the left.
  await header.evaluate((el) => {
    (window as unknown as { __dt: DataTransfer }).__dt = new DataTransfer();
    el.dispatchEvent(
      new DragEvent('dragstart', {
        bubbles: true,
        dataTransfer: (window as unknown as { __dt: DataTransfer }).__dt,
      }),
    );
  });
  const left = page.locator('[data-drop-zone="left"]');
  await expect(left).toBeVisible();
  await left.evaluate((el) => {
    const dataTransfer = (window as unknown as { __dt: DataTransfer }).__dt;
    el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  await header.evaluate((el) =>
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: new DataTransfer() })),
  );
  await expect(targets).toHaveCount(0);
  await expect(page.locator('[data-dock-zone="left"] [data-dock-panel="homer"]')).toBeVisible();
  await page.getByRole('button', { name: 'Module panels' }).click();
  await page.keyboard.press('Escape');
});
