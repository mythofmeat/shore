import { recency, threadsByCharacter, type CharacterThreadsView } from "../../browser/sidebar/order.ts"

export {
  archivedAlone,
  archivedOf,
  everyThread,
  folderNames,
  groupName,
  hiddenOf,
  liveProjects,
  NO_PROJECT,
  oneList,
  projectGroups,
  readOnlyThread,
  recency,
  runningIn,
  threadLabel,
  threadsByCharacter,
  threadsInProject,
  threadsOnScreen,
  totalUnread,
  unreadEverywhere,
  unreadIn,
  waitingOf,
  type Looking,
  type ProjectGroup,
} from "../../browser/sidebar/order.ts"
export { characterPicks, pinnedAmong, sidebarCharacters } from "../../browser/sidebar/characters.ts"
export { noteVisit, previousVisit, recentThreads, switcherThreads } from "../../browser/app/recent.ts"
export { rowTime } from "../../browser/sidebar/row_time.ts"
export { namedThread, threadIdFromText } from "../../util/thread_names.ts"

const latestIn = ({ threads }: CharacterThreadsView) => threads.map(recency).toSorted().at(-1) ?? ""

export const latestCharacter = (live: Parameters<typeof threadsByCharacter>[0]) =>
  threadsByCharacter(live).toSorted((a, b) => latestIn(b).localeCompare(latestIn(a)))[0]?.character
