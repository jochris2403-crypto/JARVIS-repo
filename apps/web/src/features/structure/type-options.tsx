import { MYSQL_TYPES } from '@jarvis/shared';

const GROUPS = [...new Set(MYSQL_TYPES.map((t) => t.group))];

/** `<optgroup>`s of every type JARVIS writes, for a type `Select` (called, not rendered: `Select` reads its children). */
export function typeOptions() {
  return GROUPS.map((group) => (
    <optgroup key={group} label={group}>
      {MYSQL_TYPES.filter((t) => t.group === group).map((t) => (
        <option key={t.name} value={t.name}>
          {t.name}
        </option>
      ))}
    </optgroup>
  ));
}
