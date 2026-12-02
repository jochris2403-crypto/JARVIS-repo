/**
 * Hand-offs to the Table Structure workspace, which owns creating, renaming and
 * dropping tables. The parameter names and order are its contract.
 */
export const structurePaths = {
  create: () => '/structure?action=create',
  open: (table: string) => `/structure?table=${encodeURIComponent(table)}`,
  rename: (table: string) => `/structure?table=${encodeURIComponent(table)}&action=rename`,
  drop: (table: string) => `/structure?table=${encodeURIComponent(table)}&action=drop`,
};
