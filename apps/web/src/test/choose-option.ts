import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/**
 * Picks an option from a `Select` (the searchable dropdown) by value or by
 * visible label — the replacement for `user.selectOptions` on a native select.
 */
export async function chooseOption(
  user: UserEvent,
  trigger: HTMLElement,
  valueOrLabel: string,
): Promise<void> {
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  const options = within(listbox).getAllByRole('option');
  const option =
    options.find((o) => o.dataset.value === valueOrLabel) ??
    options.find((o) => o.textContent?.trim() === valueOrLabel);
  if (!option) {
    throw new Error(
      `No option "${valueOrLabel}" in ${trigger.getAttribute('aria-label') ?? 'select'}; ` +
        `have: ${options.map((o) => o.dataset.value).join(', ')}`,
    );
  }
  await user.click(option);
}
