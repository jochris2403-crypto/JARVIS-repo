import type { PgManageOperation } from '@jarvis/shared';

/** The toast after a PostgreSQL change was applied. */
export function pgDoneMessage(operation: PgManageOperation, name: string): string {
  switch (operation.action) {
    case 'createSchema':
      return `Created schema ${name}`;
    case 'renameSchema':
      return `Renamed schema to ${name}`;
    case 'dropSchema':
      return `Dropped schema ${name}`;
    case 'pgCreateTable':
      return `Created table ${name}`;
    case 'pgRenameTable':
      return `Renamed table to ${name}`;
    case 'pgSetTableComment':
      return `Saved the comment of ${name}`;
    case 'pgDropTable':
      return `Dropped table ${name}`;
    case 'pgTruncateTable':
      return `Emptied table ${name}`;
    case 'pgCopyTable':
      return `Created table ${name}`;
    case 'pgAddColumn':
      return `Added ${operation.column.name} to ${name}`;
    case 'pgAlterColumn':
      return `Changed ${operation.newName ?? operation.column} of ${name}`;
    case 'pgDropColumn':
      return `Dropped ${operation.column} from ${name}`;
    case 'pgSetPrimaryKey':
      return `Set the primary key of ${name}`;
    case 'pgAddUnique':
      return `Added a unique constraint to ${name}`;
    case 'pgAddCheck':
      return `Added a check constraint to ${name}`;
    case 'pgAddForeignKey':
      return `Added a foreign key to ${name}`;
    case 'pgDropConstraint':
      return `Dropped ${operation.name} from ${name}`;
    case 'pgCreateIndex':
      return `Created index ${name}`;
    case 'pgRenameIndex':
      return `Renamed index to ${name}`;
    case 'pgDropIndex':
      return `Dropped index ${name}`;
    case 'pgCreateView':
      return `Saved view ${name}`;
    case 'pgCreateMaterializedView':
      return `Created materialized view ${name}`;
    case 'pgRefreshMaterializedView':
      return `Refreshed ${name}`;
    case 'pgRenameView':
      return `Renamed view to ${name}`;
    case 'pgDropView':
      return `Dropped view ${name}`;
    case 'pgCreateFunction':
      return `Saved ${operation.kind ?? 'function'} ${name}`;
    case 'pgDropFunction':
      return `Dropped ${operation.kind ?? 'function'} ${name}`;
    case 'pgCreateTrigger':
      return `Created trigger ${name}`;
    case 'pgDropTrigger':
      return `Dropped trigger ${name}`;
    case 'pgCreateSequence':
      return `Created sequence ${name}`;
    case 'pgAlterSequence':
      return `Changed sequence ${name}`;
    case 'pgDropSequence':
      return `Dropped sequence ${name}`;
    case 'pgCreateEnum':
      return `Created type ${name}`;
    case 'pgAddEnumValue':
      return `Added "${operation.value}" to ${name}`;
    case 'pgRenameEnumValue':
      return `Renamed "${operation.value}" to "${operation.newValue}"`;
    case 'pgDropEnum':
      return `Dropped type ${name}`;
  }
}
