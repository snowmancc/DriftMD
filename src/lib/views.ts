/**
 * Tabs that show a view of the learning topic rather than a document. They
 * live in the tab layout like documents, under addresses no file can have.
 */
export const OVERVIEW = "driftmd:主題總覽";
export const TOPIC_GRAPH = "driftmd:全貌圖";

export function isView(path: string): boolean {
  return path.startsWith("driftmd:");
}

export function viewTitle(path: string): string {
  return path.slice("driftmd:".length);
}
