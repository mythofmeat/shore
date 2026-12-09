import { cleanTag, tagSpellings, ThreadError, withThreadTags, type ThreadRecord, type ThreadsIndex } from "./threads.ts";

function hasTag(record: ThreadRecord, key: string): boolean {
  return record.tags?.some((tag) => tag.toLowerCase() === key) === true;
}

function requireTag(index: ThreadsIndex, character: string, name: string): string {
  const key = name.trim().toLowerCase();
  if (!index.threads.some((record) => hasTag(record, key))) throw new ThreadError("not_found", `none of ${character}'s threads has the tag ${JSON.stringify(name)}`);
  return key;
}

function retagged(index: ThreadsIndex, key: string, tags: (record: ThreadRecord) => string[]): ThreadsIndex {
  return { ...index, threads: index.threads.map((record) => hasTag(record, key) ? withThreadTags(record, tags(record)) : record) };
}

export function renameTag(index: ThreadsIndex, character: string, name: string, raw: string): ThreadsIndex {
  const key = requireTag(index, character, name);
  const to = cleanTag(raw);
  const known = tagSpellings(index).get(to.toLowerCase());
  const spelled = known === undefined || known.toLowerCase() === key ? to : known;
  return retagged(index, key, (record) => [...new Set((record.tags ?? []).map((tag) => tag.toLowerCase() === key ? spelled : tag))]);
}

export function deleteTag(index: ThreadsIndex, character: string, name: string): ThreadsIndex {
  const key = requireTag(index, character, name);
  return retagged(index, key, (record) => (record.tags ?? []).filter((tag) => tag.toLowerCase() !== key));
}
