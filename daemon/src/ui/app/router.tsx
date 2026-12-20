import { createRootRoute, createRoute, createRouter, Outlet, redirect, useParams } from "@tanstack/react-router"
import { ActivityPage } from "@/activity/activity-page"
import { NewThreadPage } from "@/chat/new-thread-page"
import { ThreadPage } from "@/chat/thread-page"
import { Loading } from "@/components/loading"
import { base, history } from "@/data/addresses"
import type { Place } from "@/data/find"
import { useCharacter } from "@/data/live"
import { openNotifiedWith } from "@/data/notifications"
import { pageNamed } from "@/data/settings-pages"
import { ProjectPage } from "@/projects/project-page"
import { ProjectsPage } from "@/projects/projects-page"
import { CharacterPage } from "@/settings/characters/character-page"
import { ConfigGroupPage } from "@/settings/configuration/group-page"
import { ModelPage } from "@/settings/models/model-page"
import { ProviderPage } from "@/settings/providers/provider-page"
import { SettingsPage } from "@/settings/settings-page"
import { ArchivedPage } from "@/projects/archived-page"
import { HiddenPage } from "@/threads/hidden-page"
import { BrokenApp, BrokenPage, Lost } from "./broken"
import { Shell } from "./shell"
import { Welcome } from "./welcome"

const text = (value: unknown) => (typeof value === "string" ? value : undefined)

const withProject = (search: Record<string, unknown>): { project?: string } => {
  const project = text(search["project"])
  return project === undefined ? {} : { project }
}

const forSettings = (search: Record<string, unknown>): { provider?: string; find?: string } => {
  const provider = text(search["provider"])
  const find = text(search["find"])
  return { ...(provider === undefined ? {} : { provider }), ...(find === undefined ? {} : { find }) }
}

const withQuiet = (search: Record<string, unknown>): { project?: string; quiet?: boolean } => ({
  ...withProject(search),
  ...(search["quiet"] === true ? { quiet: true } : {}),
})

const withPlace = (search: Record<string, unknown>): Place =>
  Object.fromEntries(
    ["message", "wake", "asked"].flatMap((name) => {
      const value = text(search[name])
      return value === undefined ? [] : [[name, value]]
    }),
  )

function CharacterPages() {
  const { character } = useParams({ from: "/c/$character" })
  return useCharacter() === character ? <Outlet /> : <Loading />
}

const root = createRootRoute({
  component: Shell,
  errorComponent: BrokenApp,
  beforeLoad: ({ location }) => {
    const page = /^settings\/(\w+)/u.exec(location.hash)?.[1]
    if (page !== undefined) throw redirect({ to: "/settings/$page", params: { page: pageNamed(page) }, replace: true })
  },
})

const home = createRoute({ getParentRoute: () => root, path: "/", component: Welcome })

const character = createRoute({ getParentRoute: () => root, path: "/c/$character", component: CharacterPages })

const start = createRoute({ getParentRoute: () => character, path: "/", component: Loading })

const thread = createRoute({
  getParentRoute: () => character,
  path: "/t/$thread",
  validateSearch: withPlace,
  component: ThreadPage,
})

const newThread = createRoute({
  getParentRoute: () => character,
  path: "/new",
  validateSearch: withProject,
  component: NewThreadPage,
})

const projects = createRoute({ getParentRoute: () => character, path: "/projects", component: ProjectsPage })

const project = createRoute({ getParentRoute: () => character, path: "/projects/$project", component: ProjectPage })

const activity = createRoute({
  getParentRoute: () => character,
  path: "/activity",
  validateSearch: withQuiet,
  component: ActivityPage,
})

const archived = createRoute({ getParentRoute: () => character, path: "/archived", component: ArchivedPage })

const hidden = createRoute({ getParentRoute: () => character, path: "/hidden", component: HiddenPage })

const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  beforeLoad: () => {
    throw redirect({ to: "/settings/$page", params: { page: "characters" } })
  },
})

const settingsPage = createRoute({
  getParentRoute: () => root,
  path: "/settings/$page",
  params: { parse: ({ page }) => ({ page: pageNamed(page) }), stringify: ({ page }) => ({ page }) },
  validateSearch: forSettings,
  component: SettingsPage,
})

const characterSettings = createRoute({
  getParentRoute: () => root,
  path: "/settings/characters/$name",
  component: CharacterPage,
})

const modelSettings = createRoute({
  getParentRoute: () => root,
  path: "/settings/models/$model",
  component: ModelPage,
})

const providerSettings = createRoute({
  getParentRoute: () => root,
  path: "/settings/providers/$provider",
  component: ProviderPage,
})

const configSettings = createRoute({
  getParentRoute: () => root,
  path: "/settings/configuration/$group",
  component: ConfigGroupPage,
})

export const router = createRouter({
  basepath: base,
  history,
  defaultErrorComponent: BrokenPage,
  defaultNotFoundComponent: Lost,
  routeTree: root.addChildren([
    home,
    character.addChildren([start, thread, newThread, projects, project, activity, archived, hidden]),
    settings,
    settingsPage,
    characterSettings,
    modelSettings,
    providerSettings,
    configSettings,
  ]),
})

openNotifiedWith((inCharacter, inThread) => {
  void router.navigate({ to: "/c/$character/t/$thread", params: { character: inCharacter, thread: inThread } })
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
