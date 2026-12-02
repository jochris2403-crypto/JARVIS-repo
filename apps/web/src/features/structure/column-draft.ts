import {
  columnDefinitionFromInfo,
  dataTypeIssue,
  mysqlTypeSpec,
  mysqlWordSchema,
  newIdentifierSchema,
  type ColumnDefinition,
  type ColumnInfo,
  type DataType,
  type DefaultExpression,
} from '@jarvis/shared';
import { newId } from '@/features/query/model';

/**
 * A column as the forms edit it: every field is the text or flag the user sees, so
 * half-typed input survives. `draftToDefinition` turns it into the structured
 * definition the server accepts, or says what is missing.
 */
export interface ColumnDraft {
  key: string;
  name: string;
  /** A name from MYSQL_TYPES. */
  type: string;
  /** `80`, `10,2` or `3`; for ENUM/SET the values list (see `parseValueList`). */
  size: string;
  unsigned: boolean;
  zerofill: boolean;
  nullable: boolean;
  /** `none`, `null`, `value`, or `expr:<DefaultExpression>`. */
  defaultChoice: string;
  defaultValue: string;
  onUpdate: boolean;
  autoIncrement: boolean;
  invisible: boolean;
  comment: string;
  charset: string;
  collation: string;
}

export function emptyDraft(over: Partial<ColumnDraft> = {}): ColumnDraft {
  return {
    key: newId('col'),
    name: '',
    type: 'VARCHAR',
    size: '255',
    unsigned: false,
    zerofill: false,
    nullable: true,
    defaultChoice: 'none',
    defaultValue: '',
    onUpdate: false,
    autoIncrement: false,
    invisible: false,
    comment: '',
    charset: '',
    collation: '',
    ...over,
  };
}

const needsQuotes = (value: string) => value === '' || /[,']|^\s|\s$/.test(value);

/** `a, b, 'c,d'`: comma-separated, quoting values that contain commas or quotes. */
export function formatValueList(values: string[]): string {
  return values.map((v) => (needsQuotes(v) ? `'${v.replaceAll("'", "''")}'` : v)).join(', ');
}

/** Reads `formatValueList`'s format back. Null when a quote is left open. */
export function parseValueList(text: string): string[] | null {
  const values: string[] = [];
  let i = 0;
  const skipSpaces = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  skipSpaces();
  if (i >= text.length) return [];
  for (;;) {
    skipSpaces();
    if (text[i] === "'") {
      let value = '';
      i++;
      for (;;) {
        if (i >= text.length) return null;
        if (text[i] === "'" && text[i + 1] === "'") {
          value += "'";
          i += 2;
        } else if (text[i] === "'") {
          i++;
          break;
        } else value += text[i++];
      }
      values.push(value);
      skipSpaces();
    } else {
      let value = '';
      while (i < text.length && text[i] !== ',') value += text[i++];
      values.push(value.trim());
    }
    if (i >= text.length) return values;
    if (text[i] !== ',') return null;
    i++;
  }
}

function sizeText(type: DataType): string {
  if (type.values.length > 0) return formatValueList(type.values);
  if (type.length === null) return '';
  return type.scale !== null ? `${type.length},${type.scale}` : String(type.length);
}

/** Prefills the form from a column as introspected. */
export function draftFromDefinition(definition: ColumnDefinition): ColumnDraft {
  const d = definition.default;
  return emptyDraft({
    name: definition.name,
    type: definition.type.name,
    size: sizeText(definition.type),
    unsigned: definition.type.unsigned,
    zerofill: definition.type.zerofill,
    nullable: definition.nullable,
    defaultChoice: d.kind === 'expression' ? `expr:${d.expression}` : d.kind,
    defaultValue: d.kind === 'value' ? d.value : '',
    onUpdate: definition.onUpdateCurrentTimestamp,
    autoIncrement: definition.autoIncrement,
    invisible: definition.invisible,
    comment: definition.comment,
    charset: definition.charset ?? '',
    collation: definition.collation ?? '',
  });
}

export function draftFromInfo(info: ColumnInfo): { draft: ColumnDraft; warnings: string[] } {
  const { definition, warnings } = columnDefinitionFromInfo(info);
  return { draft: draftFromDefinition(definition), warnings };
}

/** The type part of a draft, or why it is not valid yet. */
export function draftType(draft: ColumnDraft): { type: DataType | null; error: string | null } {
  const spec = mysqlTypeSpec(draft.type);
  if (!spec) return { type: null, error: 'Choose a type.' };
  const type: DataType = {
    name: spec.name,
    length: null,
    scale: null,
    unsigned: spec.numeric ? draft.unsigned : false,
    zerofill: spec.numeric ? draft.zerofill : false,
    values: [],
  };
  const size = draft.size.trim();
  if (spec.param === 'values') {
    const values = parseValueList(draft.size);
    if (!values) return { type: null, error: 'A quoted value is not closed.' };
    type.values = values;
  } else if (spec.param !== 'none' && size !== '') {
    const match = /^(\d+)\s*(?:,\s*(\d+))?$/.exec(size);
    if (!match || (match[2] !== undefined && spec.param !== 'precision')) {
      return {
        type: null,
        error:
          spec.param === 'precision' ? 'Write the size as M or M,D.' : 'The size must be a number.',
      };
    }
    type.length = Number(match[1]);
    type.scale = match[2] === undefined ? null : Number(match[2]);
  }
  const issue = dataTypeIssue(type);
  return issue ? { type: null, error: issue } : { type, error: null };
}

export function draftToDefinition(draft: ColumnDraft): {
  definition: ColumnDefinition | null;
  error: string | null;
} {
  const label = draft.name.trim() || 'the column';
  const name = newIdentifierSchema.safeParse(draft.name);
  if (!name.success) return { definition: null, error: name.error.issues[0]!.message };
  const { type, error } = draftType(draft);
  if (!type) return { definition: null, error: `${label}: ${error}` };
  const spec = mysqlTypeSpec(type.name)!;
  for (const [field, value] of [
    ['Character set', draft.charset],
    ['Collation', draft.collation],
  ] as const) {
    if (value.trim() && !mysqlWordSchema.safeParse(value.trim()).success) {
      return { definition: null, error: `${field}: use letters, digits and underscores only.` };
    }
  }
  const choice = draft.defaultChoice;
  const def: ColumnDefinition['default'] = choice.startsWith('expr:')
    ? { kind: 'expression', expression: choice.slice(5) as DefaultExpression }
    : choice === 'null'
      ? { kind: 'null' }
      : choice === 'value'
        ? { kind: 'value', value: draft.defaultValue }
        : { kind: 'none' };
  return {
    definition: {
      name: draft.name,
      type,
      nullable: draft.nullable,
      default: def,
      onUpdateCurrentTimestamp: spec.temporal ? draft.onUpdate : false,
      autoIncrement: spec.integer ? draft.autoIncrement : false,
      invisible: draft.invisible,
      comment: draft.comment,
      charset: spec.text && draft.charset.trim() ? draft.charset.trim() : null,
      collation: spec.text && draft.collation.trim() ? draft.collation.trim() : null,
    },
    error: null,
  };
}

/** Default choices that make sense for a type, as [value, label]. */
export function defaultChoices(typeName: string, nullable: boolean): [string, string][] {
  const spec = mysqlTypeSpec(typeName);
  const choices: [string, string][] = [['none', 'No default']];
  if (nullable) choices.push(['null', 'NULL']);
  if (!spec?.noLiteralDefault) choices.push(['value', 'Value…']);
  if (spec?.temporal) choices.push(['expr:CURRENT_TIMESTAMP', 'CURRENT_TIMESTAMP']);
  if (spec?.name === 'DATE') choices.push(['expr:CURRENT_DATE', 'CURRENT_DATE']);
  if (spec?.name === 'TIME') choices.push(['expr:CURRENT_TIME', 'CURRENT_TIME']);
  if (spec && ['CHAR', 'VARCHAR', 'BINARY', 'VARBINARY'].includes(spec.name)) {
    choices.push(['expr:UUID', 'UUID()']);
  }
  return choices;
}

/** Placeholder for the size field of a type, or null when it takes no size. */
export function sizeHint(typeName: string): string | null {
  const spec = mysqlTypeSpec(typeName);
  switch (spec?.param) {
    case 'length':
      return spec.lengthRequired ? 'Length' : 'Length (optional)';
    case 'precision':
      return spec.name === 'DECIMAL' ? 'M,D e.g. 10,2' : 'M,D (optional)';
    case 'fsp':
      return 'Fraction digits 0–6';
    case 'values':
      return "Values: a, b, 'c,d'";
    default:
      return null;
  }
}

/** What the size field holds after switching a draft to another type. */
export function retype(draft: ColumnDraft, typeName: string): ColumnDraft {
  const spec = mysqlTypeSpec(typeName);
  const size =
    spec?.name === 'VARCHAR' || spec?.name === 'VARBINARY'
      ? '255'
      : spec?.name === 'DECIMAL'
        ? '10,2'
        : spec?.param === 'values' && mysqlTypeSpec(draft.type)?.param === 'values'
          ? draft.size
          : '';
  const next = { ...draft, type: typeName, size };
  const allowed = defaultChoices(typeName, next.nullable).map(([value]) => value);
  if (!allowed.includes(next.defaultChoice)) next.defaultChoice = 'none';
  return next;
}
