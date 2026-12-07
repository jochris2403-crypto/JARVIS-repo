import { expect, type Locator, type Page } from '@playwright/test';

export const mysql = {
  host: process.env.JARVIS_TEST_MYSQL_HOST,
  port: process.env.JARVIS_TEST_MYSQL_PORT ?? '3306',
  user: process.env.JARVIS_TEST_MYSQL_USER,
  password: process.env.JARVIS_TEST_MYSQL_PASSWORD ?? '',
  database: process.env.JARVIS_TEST_MYSQL_DATABASE ?? 'jarvis_demo',
};

export const mysqlConfigured = Boolean(mysql.host && mysql.user);

export const uniqueName = (label: string) =>
  `${label} ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** Creates a connection to the dev database through the UI and waits until its schema is loaded. */
export async function connectToDemoDatabase(page: Page, label = 'E2E'): Promise<string> {
  const name = uniqueName(label);
  await page.goto('/overview');
  await expect(page.getByText('Server online')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'New connection' }).click();
  // The dialog first asks which kind of database.
  await page.getByRole('button', { name: /^MySQL —/ }).click();
  // Scoped to the dialog: other labelled elements (e.g. a "SupportTickets" tree row) match too.
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Connection name').fill(name);
  await dialog.getByLabel('Host').fill(mysql.host!);
  await dialog.getByLabel('Port').fill(mysql.port);
  await dialog.getByLabel('Username').fill(mysql.user!);
  await dialog.getByLabel('Password').fill(mysql.password);
  await dialog.getByLabel('Default database').fill(mysql.database);
  await dialog.getByRole('button', { name: 'Save & connect' }).click();
  await expect(page.getByLabel('Schema totals')).toBeVisible();
  return name;
}

/**
 * Picks an option from a JARVIS `Select` (searchable dropdown) — the
 * replacement for Playwright's `selectOption` on a native select. Matches the
 * option's value or, with `{ label }`, its visible text.
 */
export async function chooseOption(
  trigger: Locator,
  option: string | { label: string },
): Promise<void> {
  await trigger.click();
  const listbox = trigger.page().getByRole('listbox');
  const target =
    typeof option === 'string'
      ? listbox
          .locator(`[role="option"][data-value="${option.replace(/"/g, '\\"')}"]`)
          .or(listbox.getByRole('option', { name: option, exact: true }))
      : listbox.getByRole('option', { name: option.label, exact: true });
  await target.first().click();
  await expect(listbox).toBeHidden();
}

/** Controls on screen whose middle is covered by something else, or clipped with no scrolling to it. */
export async function unclickable(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const controls = document.querySelectorAll(
      'button, a[href], [role="tab"], [role="combobox"], input, textarea',
    );
    for (const el of Array.from(controls)) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (r.width < 2 || r.height < 2 || st.visibility === 'hidden') continue;
      if (st.pointerEvents === 'none' || Number(st.opacity) === 0) continue;
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      // Below the fold of a scrollable box is fine: scrolling reaches it.
      let scrolledAway = false;
      let clipped = false;
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const ar = a.getBoundingClientRect();
        const outY = y < ar.top || y > ar.bottom;
        const outX = x < ar.left || x > ar.right;
        if (!outX && !outY) continue;
        const scrollY = /auto|scroll/.test(cs.overflowY) && a.scrollHeight > a.clientHeight;
        const scrollX = /auto|scroll/.test(cs.overflowX) && a.scrollWidth > a.clientWidth;
        if ((outY && !scrollY) || (outX && !scrollX)) clipped = true;
        else scrolledAway = true;
        break;
      }
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40);
      if (clipped) {
        out.push(`${name}: clipped`);
        continue;
      }
      if (scrolledAway) continue;
      // Probe the middle of the part that shows: a row half scrolled out of its box is
      // reached where it shows, not at the edge of the box.
      let [px, py] = [x, y];
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const ar = a.getBoundingClientRect();
        const top = Math.max(r.top, ar.top);
        const bottom = Math.min(r.bottom, ar.bottom);
        const left = Math.max(r.left, ar.left);
        const right = Math.min(r.right, ar.right);
        if (bottom > top && right > left) [px, py] = [(left + right) / 2, (top + bottom) / 2];
        break;
      }
      const hit = document.elementFromPoint(px, py);
      if (hit && (hit === el || el.contains(hit))) continue;
      // Inside a scroll box but past the edge of an outer one (a zone that scrolls).
      let outer = false;
      for (let a: Element | null = el; a; a = a.parentElement) {
        const zone = a.closest('[data-dock-zone]');
        if (!zone) break;
        const zr = zone.getBoundingClientRect();
        outer = y < zr.top || y > zr.bottom || x < zr.left || x > zr.right;
        break;
      }
      if (!outer) out.push(`${name}: covered by ${hit?.tagName ?? 'nothing'}`);
    }
    return out;
  });
}
