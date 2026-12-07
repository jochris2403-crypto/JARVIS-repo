import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Select } from '@/components/ui/select';
import { normalizeUiScale } from '@/stores/ui-store';

const TABLES = ['customers', 'orders', 'order_items', 'products', 'Tags'];

function Harness({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Select aria-label="Table" value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="">Choose a table…</option>
        <optgroup label="Tables">
          {TABLES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </optgroup>
      </Select>
      <output>{value || 'none'}</output>
    </>
  );
}

describe('Select', () => {
  it('shows the placeholder, then the chosen label', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole('combobox', { name: 'Table' });
    expect(trigger).toHaveTextContent('Choose a table…');

    await user.click(trigger);
    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getAllByRole('option')).toHaveLength(TABLES.length);
    expect(within(listbox).getByText('Tables')).toBeInTheDocument();
    await user.click(within(listbox).getByRole('option', { name: 'products' }));

    expect(trigger).toHaveTextContent('products');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('starts searching when you type on the closed control; Enter picks the top match', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    screen.getByRole('combobox', { name: 'Table' }).focus();

    await user.keyboard('ord');
    const search = screen.getByRole('combobox', { name: 'Type to filter' });
    expect(search).toHaveValue('ord');
    // "orders" and "order_items" start with "ord"; nothing else matches.
    expect(
      within(screen.getByRole('listbox'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['orders', 'order_items']);

    await user.keyboard('{ArrowDown}{Enter}');
    expect(screen.getByText('order_items', { selector: 'output' })).toBeInTheDocument();
  });

  it('matches anywhere in the label, case-insensitively, and says when nothing matches', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('combobox', { name: 'Table' }));
    await user.keyboard('TAG');
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    await user.keyboard('zzz');
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('lets you clear back to the placeholder once a value is set', async () => {
    const user = userEvent.setup();
    render(<Harness initial="orders" />);
    await user.click(screen.getByRole('combobox', { name: 'Table' }));
    await user.click(screen.getByRole('option', { name: 'Choose a table…' }));
    expect(screen.getByText('none', { selector: 'output' })).toBeInTheDocument();
  });
});

describe('normalizeUiScale', () => {
  it('snaps saved values to the nearest supported scale', () => {
    expect(normalizeUiScale(0.7)).toBe(0.7);
    expect(normalizeUiScale(1.5)).toBe(1.5);
    expect(normalizeUiScale(2)).toBe(1.5);
    expect(normalizeUiScale(0.3)).toBe(0.5);
    expect(normalizeUiScale('big')).toBe(0.85);
  });
});
