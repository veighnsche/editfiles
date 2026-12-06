export interface TableDoc {
  id: string;
  name: string;
  ext: string;
}

export interface TableSheet {
  name: string;
  rows: string[][];
  truncated: boolean;
}

export interface TableData {
  format: string;
  sheets: TableSheet[];
}

export interface TableWorking {
  sheets: TableSheet[];
  activeSheet: number;
  format: string;
  delimiter: string;
}

export interface WorkspaceMenuItem {
  label?: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  action?: () => void;
}

export interface TableHost {
  readTable(): Promise<TableData>;
  loadWorking(): Promise<TableWorking | null>;
  saveWorking(working: TableWorking): Promise<void>;
  exportCsv(rows: string[][], delimiter: string, suggestedName: string): Promise<void>;
  notify(message: string): void;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
}
