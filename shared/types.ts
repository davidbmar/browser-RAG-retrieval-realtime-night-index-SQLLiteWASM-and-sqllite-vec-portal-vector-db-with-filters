export interface TranscriptChunk {
  id: string;
  doc_id: string;
  ts_start: number;
  ts_end: number;
  speaker: string;
  text: string;
}

export interface SearchResult extends TranscriptChunk {
  score: number;
}

export interface SearchFilters {
  doc_id?: string;
  speaker?: string;
  ts_start?: number;
  ts_end?: number;
}

export const EMBEDDING_DIM = 384;
export const DEFAULT_MODEL = 'Xenova/all-MiniLM-L6-v2';
