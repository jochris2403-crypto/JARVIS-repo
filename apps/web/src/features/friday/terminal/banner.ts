import { names } from '@/lib/names';
/** The greeting a new terminal prints before the shell's first prompt. */

/** Letter-spaced, so it reads in any monospace font (block glyphs leave gaps). */
const LOGO = 'S · T · A · R · K';

const TIPS = [
  'Click any file:line in the output to open it in the editor.',
  'Drag a file from the explorer onto the terminal to type its path.',
  'Protocols (⚡) run your build and test commands in one click.',
  'Long commands tell you when they finish, even if you are elsewhere.',
  'Select code in the editor and send it here with the Run selection shortcut.',
  'Drag the panel header to dock the terminal on the left, right or bottom.',
  'Close the page: this shell keeps running and is here when you come back.',
];

function greeting(hour: number, stark: boolean): string {
  const who = stark ? ', boss' : '';
  if (hour < 5) return stark ? 'Burning the midnight oil, boss?' : 'Working late?';
  if (hour < 12) return `Good morning${who}.`;
  if (hour < 18) return `Good afternoon${who}.`;
  return `Good evening${who}.`;
}

const rgb = (hex: string) => {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};

/** Mixes two #rrggbb colours as a truecolor escape. */
function gradientAt(from: string, to: string, t: number): string {
  const a = rgb(from);
  const b = rgb(to);
  const c = a.map((v, i) => Math.round(v + (b[i]! - v) * t));
  return `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;
}

export interface BannerInfo {
  repo: string;
  branch: string | null;
  shell: string;
  cols: number;
  accent: string;
  /** Second colour of the logo gradient. */
  accent2: string;
  now?: Date;
  tipIndex?: number;
}

export function bannerText(info: BannerInfo): string {
  const reset = '\x1b[0m';
  const dim = '\x1b[2m';
  const now = info.now ?? new Date();
  const tip = TIPS[(info.tipIndex ?? now.getMinutes()) % TIPS.length];
  const where = `${info.repo}${info.branch ? ` on ${info.branch}` : ''} · ${info.shell}`;
  // Narrow panels (docked left or right) get two short lines.
  if (info.cols < 64) {
    return [
      '',
      ` ${gradientAt(info.accent, info.accent, 0)}◉${reset} \x1b[1m${gradientAt(info.accent, info.accent2, 0.5)}STARK${reset} \x1b[1m${names().module('friday')}${reset}`,
      ` ${dim}${where}${reset}`,
      ` ${greeting(now.getHours(), names().stark)}`,
      '',
      '',
    ].join('\r\n');
  }
  let logo = ' \x1b[1m';
  [...LOGO].forEach((ch, i) => {
    logo += gradientAt(info.accent, info.accent2, i / (LOGO.length - 1)) + ch;
  });
  logo += reset;
  // The reactor ring, then the name.
  const ring = `${gradientAt(info.accent, info.accent, 0)}◉${reset}`;
  return [
    '',
    ` ${ring}${logo}   ${dim}│${reset} \x1b[1m${names().module('friday')} terminal${reset}`,
    `    ${dim}${where}${reset}`,
    '',
    ` ${greeting(now.getHours(), names().stark)} ${dim}${tip}${reset}`,
    '',
    '',
  ].join('\r\n');
}
