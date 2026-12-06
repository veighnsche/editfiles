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

export interface TextDoc {
  id: string;
  name: string;
  ext: string;
}

export interface TextHost {
  readText(): Promise<string>;
  loadWorking(): Promise<string | null>;
  saveWorking(text: string): Promise<void>;
  saveCopy(text: string, suggestedName: string): Promise<void>;
  notify(message: string): void;
  copyText?(text: string): Promise<boolean>;
  showMenu?(x: number, y: number, items: WorkspaceMenuItem[]): void;
}

export interface FontDoc {
  id: string;
  name: string;
  ext: string;
  size: number | string;
}

export interface FontHost {
  fontUrl(): Promise<string>;
  releaseUrl?(url: string): void;
  saveCopy(): Promise<void>;
}

export interface DocumentDoc {
  id: string;
  name: string;
  ext: string;
}

export interface DocumentHost {
  readText(): Promise<string>;
  saveCopy(): Promise<void>;
  notify(message: string): void;
}

export interface ArchiveDoc {
  id: string;
  name: string;
  ext: string;
  size?: number;
}

export interface ArchiveEntry {
  name: string;
  size: number;
  is_dir: boolean;
}

export interface ArchiveData {
  format: string;
  entries: ArchiveEntry[];
  truncated: boolean;
}

export type ArchiveCreateFormat = "zip" | "7z" | "tar" | "tgz" | "gz";

export interface ArchiveHost {
  list(): Promise<ArchiveData>;
  extract(): Promise<string>;
  create(format: ArchiveCreateFormat, folder: boolean): Promise<string | null>;
  saveCopy(): Promise<void>;
}
