import { CQL_NATIVE_TYPES } from '@jarvis/shared';
import { Input } from '@/components/ui/input';

const COMMON = [
  'list<text>',
  'set<text>',
  'map<text, text>',
  'map<text, int>',
  'frozen<list<int>>',
  'tuple<int, text>',
  'vector<float, 3>',
];

/**
 * A CQL type typed as text, with suggestions: every native type, common
 * collections and the keyspace's user-defined types (frozen where they must be).
 */
export function CqlTypeInput({
  id,
  value,
  onChange,
  udts,
  invalid,
  label,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  udts: readonly string[];
  invalid?: boolean;
  label: string;
}) {
  const listId = `${id}-types`;
  return (
    <>
      <Input
        id={id}
        value={value}
        list={listId}
        spellCheck={false}
        autoComplete="off"
        placeholder="text"
        aria-label={label}
        aria-invalid={invalid ? true : undefined}
        className="h-7 font-mono text-xs"
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={listId}>
        {CQL_NATIVE_TYPES.map((t) => (
          <option key={t} value={t} />
        ))}
        {COMMON.map((t) => (
          <option key={t} value={t} />
        ))}
        {udts.flatMap((t) => {
          // Unquoted names are folded to lower case, so mixed-case types need quotes.
          const ref = /[A-Z]/.test(t) ? `"${t}"` : t;
          return [
            <option key={t} value={ref} />,
            <option key={`f:${t}`} value={`frozen<${ref}>`} />,
          ];
        })}
      </datalist>
    </>
  );
}
