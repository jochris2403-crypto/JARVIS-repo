/**
 * Protocols: one-click commands for the terminal. Some are suggested from the files
 * of the repository (npm scripts, Maven, Gradle, Make); the rest are saved by the user.
 */
export interface Protocol {
  id: string;
  name: string;
  command: string;
  source: 'npm' | 'maven' | 'gradle' | 'make' | 'git' | 'custom';
}

/** Always offered: a quick look at the repository. */
export const GIT_PROTOCOLS: Protocol[] = [
  { id: 'git:status', name: 'Status report', command: 'git status -sb', source: 'git' },
  {
    id: 'git:log',
    name: 'Mission log',
    command: 'git log --oneline --graph --decorate -15',
    source: 'git',
  },
  {
    id: 'git:who',
    name: 'Who built this?',
    command: 'git shortlog -sn --no-merges | head -10',
    source: 'git',
  },
];

/** Suggestions from the repository's top-level files; `scripts` are package.json's. */
export function suggestProtocols(
  files: ReadonlySet<string>,
  scripts: Record<string, string> | null,
): Protocol[] {
  const out: Protocol[] = [];
  if (scripts) {
    const runner = files.has('pnpm-lock.yaml') ? 'pnpm' : files.has('yarn.lock') ? 'yarn' : 'npm';
    for (const name of Object.keys(scripts).slice(0, 12)) {
      const command =
        runner === 'npm'
          ? name === 'test' || name === 'start'
            ? `npm ${name}`
            : `npm run ${name}`
          : `${runner} ${name}`;
      out.push({ id: `npm:${name}`, name, command, source: 'npm' });
    }
  }
  if (files.has('pom.xml')) {
    const mvn = files.has('mvnw') ? './mvnw' : 'mvn';
    out.push(
      { id: 'mvn:compile', name: 'Compile', command: `${mvn} -q compile`, source: 'maven' },
      { id: 'mvn:test', name: 'Test', command: `${mvn} test`, source: 'maven' },
      { id: 'mvn:package', name: 'Package', command: `${mvn} package`, source: 'maven' },
    );
  }
  if (files.has('build.gradle') || files.has('build.gradle.kts')) {
    const gradle = files.has('gradlew') ? './gradlew' : 'gradle';
    out.push(
      { id: 'gradle:build', name: 'Build', command: `${gradle} build`, source: 'gradle' },
      { id: 'gradle:test', name: 'Test', command: `${gradle} test`, source: 'gradle' },
    );
  }
  if (files.has('Makefile'))
    out.push({ id: 'make', name: 'make', command: 'make', source: 'make' });
  return out;
}
