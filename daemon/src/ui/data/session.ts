import { loginCodeIn } from "../../browser/login_link.ts"
import { connection } from "./shore"

export { DEFAULT_WEB_PORT, loginLink, loopbackOrigin } from "../../browser/login_link.ts"

const EXPIRED = "This sign-in link has expired or was already used. Sign in with the password instead."

export function start() {
  const code = loginCodeIn(location.hash)
  if (code === undefined) {
    connection.connect()
    return
  }
  history.replaceState(history.state, "", location.pathname + location.search)
  connection.signIn({ code }, EXPIRED).catch(() => undefined)
}
