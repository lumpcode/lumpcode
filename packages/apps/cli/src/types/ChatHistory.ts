import type { ChatHistoryItem } from './ChatHistoryItem';

export type ChatHistory = (ChatHistoryItem | ChatHistory)[];
