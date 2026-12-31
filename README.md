# Shore

Persistent AI character engine. Shore is a self-hosted daemon that manages each character's conversations, threads, projects, and memory, wakes characters for scheduled reminders, and serves a browser client. The `shore` command provides both the daemon and a CLI, and a desktop app wraps the browser client.

## Install

Every [release](https://github.com/mythofmeat/shore/releases) has `shore` packages for Arch (`.pkg.tar.zst`), Fedora (`.rpm`) and Debian (`.deb`), and the desktop app for Arch, Fedora and macOS. The `shore` packages install the `shore-daemon` systemd service, which runs as its own `shore` user once you enable it:

```sh
sudo systemctl enable --now shore-daemon
```

With Homebrew:

```sh
brew install mythofmeat/shore/shore
brew install --cask mythofmeat/shore/shore-desktop
```

With Docker, from a checkout of this repository:

```sh
docker compose up -d --build
```

`compose.yaml` keeps the config in `./config`, the characters' workspaces in `./workspace`, and the rest in volumes. To run each character's tools as its own user, set `SHORE_CHARACTER_USERS` when building to a space-separated list of `name:uid`, such as `ada:2001 bea:2002`, and set each character's `tools.user` to its name.

## First run

Start the daemon with `shore daemon`, or through the service or compose, and open <http://127.0.0.1:7340>. The first visit asks you to choose a password. Add a provider and its key under Settings, then create a character.

To talk to a character from the terminal, sign the CLI in to the daemon and send a message (for example, to a character named `ada`):

```sh
shore sign-in 127.0.0.1
shore --character ada msg send "Hello"
```

`shore --help` lists all commands. `shore daemon --help` lists the directories and environment variables the daemon reads.

## Develop

The daemon and CLI are TypeScript on [Bun](https://bun.sh), in `daemon/`. The desktop app is Electron, in `desktop/`.

```sh
cd daemon
bun install
bun run start
bun test
bun run typecheck
bun run lint
```

What Shore does is written down in `features/`, as Gherkin. The scenarios are for reading; nothing runs them. `tests.json` in each folder names the tests behind each one, and `bun run lint:spec` checks that they are still there.

Work lands on `dev`. `contrib/release.sh minor` (or `patch`, `major`) puts the next version there and opens a pull request from `dev` to `main`; merging it releases that version, with the pull request's description as the release notes.

## License

MIT or Apache-2.0, at your option.
