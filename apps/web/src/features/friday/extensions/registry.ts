/**
 * The extensions F.R.I.D.A.Y. ships with. Every one starts disabled; the user
 * turns them on in the Extensions view. Their code is loaded only once enabled
 * (and, for formatters, only when a file is formatted).
 */

export type ExtensionCategory = 'AI' | 'Formatters' | 'Languages' | 'Editor';

export type SettingValue = string | number | boolean;

export interface ExtensionSetting {
  key: string;
  label: string;
  type: 'number' | 'boolean' | 'select';
  default: SettingValue;
  options?: readonly { value: string; label: string }[];
  min?: number;
  max?: number;
}

export interface ExtensionDef {
  id: string;
  name: string;
  description: string;
  category: ExtensionCategory;
  /** Shown as chips, e.g. "Java". */
  tags: readonly string[];
  /** For formatters: the files it formats. */
  files?: RegExp;
  settings: readonly ExtensionSetting[];
}

const tabWidth = (value: number): ExtensionSetting => ({
  key: 'tabWidth',
  label: 'Indent size',
  type: 'number',
  default: value,
  min: 1,
  max: 8,
});
const useTabs: ExtensionSetting = {
  key: 'useTabs',
  label: 'Indent with tabs',
  type: 'boolean',
  default: false,
};
const printWidth = (value: number): ExtensionSetting => ({
  key: 'printWidth',
  label: 'Line width',
  type: 'number',
  default: value,
  min: 40,
  max: 240,
});

export const PRETTIER_FILES =
  /\.(m?[jt]sx?|cjs|cts|json5?|jsonc|css|scss|less|html?|vue|md|markdown|ya?ml|graphql|gql)$/i;
export const JSP_FILES = /\.(jsp|jspf|jspx|tag|tagx)$/i;
export const XML_FILES = /\.(xml|xsd|xsl|xslt|svg|pom|wsdl|xhtml|tld|plist|csproj|props|targets)$/i;
export const SQL_FILES = /\.(sql|ddl|dml|mysql|pgsql)$/i;

export const EXTENSIONS: readonly ExtensionDef[] = [
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    description:
      "AI code suggestions as you type, shown as grey text: Tab accepts, Esc dismisses, Alt+\\ asks for one. Runs through GitHub's official Copilot language server (installed on first use) with your GitHub account; needs a Copilot plan (the free one works).",
    category: 'AI',
    tags: ['AI', 'Completions'],
    settings: [
      { key: 'autoTrigger', label: 'Suggest while typing', type: 'boolean', default: true },
    ],
  },
  {
    id: 'java-formatter',
    name: 'Java Formatter',
    description:
      'Formats Java source the way Prettier does: consistent indentation, spacing, wrapping of long lines, one statement per line.',
    category: 'Formatters',
    tags: ['Java'],
    files: /\.java$/i,
    settings: [tabWidth(4), useTabs, printWidth(100)],
  },
  {
    id: 'jsp-formatter',
    name: 'JSP Formatter',
    description:
      'Re-indents JSP and HTML pages by tag nesting — JSTL and custom tags included, with scriptlet braces (<% if (…) { %>) indenting the markup between them. Only whitespace at the start and end of lines changes; scriptlets, EL and <pre> are left alone.',
    category: 'Formatters',
    tags: ['JSP', 'JSTL', 'HTML'],
    files: JSP_FILES,
    settings: [tabWidth(4), useTabs],
  },
  {
    id: 'prettier',
    name: 'Prettier',
    description:
      'The opinionated code formatter for JavaScript, TypeScript, JSX, JSON, CSS, SCSS, Less, HTML, Vue, Markdown, YAML and GraphQL.',
    category: 'Formatters',
    tags: ['JavaScript', 'TypeScript', 'CSS', 'HTML', 'JSON', 'Markdown', 'YAML'],
    files: PRETTIER_FILES,
    settings: [
      tabWidth(2),
      useTabs,
      printWidth(80),
      { key: 'semi', label: 'Semicolons', type: 'boolean', default: true },
      { key: 'singleQuote', label: 'Single quotes', type: 'boolean', default: false },
      {
        key: 'trailingComma',
        label: 'Trailing commas',
        type: 'select',
        default: 'all',
        options: [
          { value: 'all', label: 'Everywhere possible' },
          { value: 'es5', label: 'ES5 (objects, arrays)' },
          { value: 'none', label: 'None' },
        ],
      },
    ],
  },
  {
    id: 'xml-formatter',
    name: 'XML Formatter',
    description:
      'Formats XML documents — Maven POMs, Spring and web.xml configuration, XSD, XSLT, SVG — with one element per line and wrapped attributes.',
    category: 'Formatters',
    tags: ['XML', 'POM', 'XSD', 'SVG'],
    files: XML_FILES,
    settings: [
      tabWidth(4),
      useTabs,
      printWidth(120),
      {
        key: 'whitespace',
        label: 'Text whitespace',
        type: 'select',
        default: 'ignore',
        options: [
          { value: 'ignore', label: 'Reflow (configuration files)' },
          { value: 'strict', label: 'Keep exactly (documents)' },
        ],
      },
    ],
  },
  {
    id: 'sql-formatter',
    name: 'SQL Formatter',
    description:
      'Formats SQL scripts: one clause per line, indented sub-queries, consistent keyword case.',
    category: 'Formatters',
    tags: ['SQL', 'MySQL'],
    files: SQL_FILES,
    settings: [
      {
        key: 'language',
        label: 'Dialect',
        type: 'select',
        default: 'mysql',
        options: [
          { value: 'mysql', label: 'MySQL' },
          { value: 'mariadb', label: 'MariaDB' },
          { value: 'postgresql', label: 'PostgreSQL' },
          { value: 'sqlite', label: 'SQLite' },
          { value: 'plsql', label: 'Oracle PL/SQL' },
          { value: 'transactsql', label: 'SQL Server (T-SQL)' },
          { value: 'sql', label: 'Standard SQL' },
        ],
      },
      {
        key: 'keywordCase',
        label: 'Keywords',
        type: 'select',
        default: 'upper',
        options: [
          { value: 'upper', label: 'UPPER CASE' },
          { value: 'lower', label: 'lower case' },
          { value: 'preserve', label: 'As written' },
        ],
      },
      tabWidth(2),
    ],
  },
  {
    id: 'format-on-save',
    name: 'Format on Save',
    description:
      'Formats a file every time it is saved, with whichever enabled formatter handles it. Needs a formatter extension.',
    category: 'Editor',
    tags: ['Formatting'],
    settings: [],
  },
  {
    id: 'jsp-language',
    name: 'JSP Language Support',
    description:
      'Syntax highlighting for .jsp, .jspf and .tag files (HTML with embedded JavaScript and CSS), and an outline of the methods declared in <%! %> for ⌘O.',
    category: 'Languages',
    tags: ['JSP'],
    settings: [],
  },
  {
    id: 'bracket-colors',
    name: 'Bracket Pair Colorizer',
    description:
      'Colours matching brackets by nesting depth, so you can see which ones belong together.',
    category: 'Editor',
    tags: ['Readability'],
    settings: [],
  },
  {
    id: 'indent-guides',
    name: 'Indent Guides',
    description: 'Thin vertical lines at each indentation level.',
    category: 'Editor',
    tags: ['Readability'],
    settings: [],
  },
  {
    id: 'minimap',
    name: 'Minimap',
    description:
      'A zoomed-out overview of the whole file at the right edge; click or drag it to scroll.',
    category: 'Editor',
    tags: ['Navigation'],
    settings: [
      {
        key: 'displayText',
        label: 'Show',
        type: 'select',
        default: 'blocks',
        options: [
          { value: 'blocks', label: 'Blocks' },
          { value: 'characters', label: 'Characters' },
        ],
      },
    ],
  },
  {
    id: 'word-wrap',
    name: 'Word Wrap',
    description: 'Wraps long lines at the edge of the editor instead of scrolling sideways.',
    category: 'Editor',
    tags: ['Layout'],
    settings: [],
  },
  {
    id: 'todo-highlight',
    name: 'TODO Highlight',
    description: 'Highlights TODO, FIXME, HACK, BUG, XXX and NOTE so they stand out.',
    category: 'Editor',
    tags: ['Readability'],
    settings: [],
  },
  {
    id: 'color-preview',
    name: 'Color Preview',
    description: 'Shows a swatch next to CSS colours: #hex, rgb(), hsl().',
    category: 'Editor',
    tags: ['CSS'],
    settings: [],
  },
  {
    id: 'whitespace',
    name: 'Trailing Whitespace',
    description:
      'Marks spaces at the end of lines, and can remove them and add a final newline when you save.',
    category: 'Editor',
    tags: ['Cleanup'],
    settings: [
      { key: 'highlight', label: 'Highlight trailing spaces', type: 'boolean', default: true },
      { key: 'trimOnSave', label: 'Trim on save', type: 'boolean', default: false },
      { key: 'finalNewline', label: 'Final newline on save', type: 'boolean', default: false },
      { key: 'renderAll', label: 'Show all whitespace', type: 'boolean', default: false },
    ],
  },
  {
    id: 'vim',
    name: 'Vim',
    description: 'Vim key bindings: normal, insert and visual modes, motions, :w to save.',
    category: 'Editor',
    tags: ['Keymap'],
    settings: [],
  },
];

export const CATEGORY_ORDER: readonly ExtensionCategory[] = [
  'AI',
  'Formatters',
  'Languages',
  'Editor',
];

export function extensionById(id: string): ExtensionDef | undefined {
  return EXTENSIONS.find((e) => e.id === id);
}

/** Formatter ids, in priority order, that can format `path`. */
export function formattersFor(path: string): ExtensionDef[] {
  return EXTENSIONS.filter((e) => e.category === 'Formatters' && e.files?.test(path));
}
