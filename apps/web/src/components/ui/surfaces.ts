/**
 * Shared looks of floating surfaces (menus, popovers, tooltips, the select list): a
 * slightly translucent, blurred panel that rises in quickly from the side it opens on.
 */

export const floatingSurface =
  'border border-border-strong bg-surface-overlay/95 text-fg shadow-overlay backdrop-blur-xl';

/** Short on purpose: a closing menu must not linger over what is clicked next. */
export const floatingMotion = [
  'ease-smooth',
  'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97] data-[state=open]:duration-150',
  'data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1',
  'data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1',
  'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.98] data-[state=closed]:duration-100',
].join(' ');
