// has to match tools/omr/helper.py

export const OMR_PORT = 47831;

export interface HealthInfo {
  api: 1;
  engine: 'copisteria';
  version: string;
  commit: string;
  detector: string;
  check: string | null;
  device: 'cpu' | 'cuda';
  busy: boolean;
  maxPages: number;
  maxBytes: number;
}

export type PageKind = 'vector' | 'scan' | 'image';

export interface JobCreated {
  id: string;
  pages: number;
  kinds: PageKind[];
}

export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type JobStage = 'render' | 'detect' | 'read' | 'write' | 'check';

export interface JobStatus {
  state: JobState;
  page: number;
  pages: number;
  stage: JobStage | null;
  done: number;
  // seconds, eta is null until a page is done
  elapsed: number;
  eta: number | null;
  warnings: string[];
  error: string | null;
}

export interface PageResult {
  page: number;
  kind: PageKind;
  measures: number;
  notes: number;
  seconds: number;
  skipped: boolean;
}

export interface JobResult {
  musicxml: string;
  check: string | null;
  pages: PageResult[];
  warnings: string[];
}

export interface HelperError {
  error: string;
}
