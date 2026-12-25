Feature: Running the daemon
  The daemon is the process that holds the characters, calls the models and
  answers the clients. "shore daemon" runs it in the foreground, for a service
  manager or a container to look after. It keeps its files in a config folder,
  a data folder, a cache folder and a runtime folder.

  Rule: Shore's folders are the user's standard ones unless the environment names others

    Scenario: Shore's folders when the environment names none
      Given no environment variable names a folder for Shore
      When Shore starts
      Then its config is in "~/.config/shore"
      And its data is in "~/.local/share/shore"
      And its cache is in "~/.cache/shore"
      And its runtime files are in "shore" in the system's folder for temporary files

    Scenario Outline: An environment variable moves one of Shore's folders
      Given the environment variable <variable> is "/opt/files"
      When Shore starts
      Then its <kind> folder is "<folder>"

      Examples:
        | variable          | kind    | folder           |
        | SHORE_CONFIG_DIR  | config  | /opt/files       |
        | XDG_CONFIG_HOME   | config  | /opt/files/shore |
        | SHORE_DATA_DIR    | data    | /opt/files       |
        | XDG_DATA_HOME     | data    | /opt/files/shore |
        | SHORE_CACHE_DIR   | cache   | /opt/files       |
        | XDG_CACHE_HOME    | cache   | /opt/files/shore |
        | SHORE_RUNTIME_DIR | runtime | /opt/files       |
        | XDG_RUNTIME_DIR   | runtime | /opt/files/shore |

    Scenario: Shore's own variable wins over the standard one
      Given SHORE_DATA_DIR and XDG_DATA_HOME name different folders
      When Shore starts
      Then its data is in the folder that SHORE_DATA_DIR names

  Rule: An address given when the daemon starts wins over the one in the config

    Scenario Outline: The daemon listens on the first address it is given
      Given the config sets "daemon.web.bind_addr" to "127.0.0.1:7001"
      And SHORE_WEB_ADDR is <environment>
      When the user runs "<command>"
      Then the daemon listens on port <port>

      Examples:
        | environment    | command                            | port |
        | not set        | shore daemon                       | 7001 |
        | 127.0.0.1:7002 | shore daemon                       | 7002 |
        | 127.0.0.1:7002 | shore daemon --addr 127.0.0.1:7003 | 7003 |

  Rule: Only one daemon uses a data folder at a time

    Scenario: A second daemon is started on the same data folder
      Given a daemon is running
      When another daemon is started with the same data folder
      Then the second one refuses to start
      And it says which daemon has the folder, with its process id and when it started

    Scenario: A daemon that was killed doesn't keep its data folder
      Given the daemon was killed before it could shut down
      When Shore starts
      Then the new daemon takes over the data folder

  Rule: A daemon that can't start says why and exits with a failure

    Scenario Outline: Something the daemon needs is missing or wrong
      Given <problem>
      When the daemon is started
      Then it says <reason>
      And it exits with status 1

      Examples:
        | problem                                  | reason                                            |
        | another program listens on its port      | which address it couldn't listen on               |
        | the config has a mistake in it           | which file has the mistake, and what it is        |
        | "--config" names a file that isn't there | that the file does not exist                      |
        | "--config" names a folder                | that it needs a config file, and not a folder     |
        | SHORE_WEB_ADDR is not a host and a port  | that SHORE_WEB_ADDR is invalid, and what it needs |

    Scenario: Data from a release that is too old is left as it was
      Given the data folder was last used by a Shore older than 4.77
      And that release's data was never converted
      When the daemon is started
      Then it refuses to start, and names the release that converts the data
      And the old data is left as it was

  Rule: The daemon finishes the work under way before it stops

    Scenario Outline: Work under way is finished first
      Given <work> is under way
      When the daemon is asked to stop
      Then it stops only once <work> is finished

      Examples:
        | work         |
        | a reply      |
        | a wake       |
        | a compaction |

    Scenario: A message sent while the daemon is stopping is refused
      Given the daemon is waiting for a reply before it stops
      When the user sends a message
      Then Shore refuses because it is shutting down
      And the user is told to send it again after the restart

    Scenario Outline: The daemon waits only so long
      Given "daemon.shutdown_grace" is <setting>
      And a long reply is being written
      When <time> have passed since the daemon was asked to stop
      Then the daemon stops without waiting for the reply

      Examples:
        | setting     | time       |
        | not set     | 29 minutes |
        | set to "5m" | 5 minutes  |

    Scenario: Asking a second time stops the daemon sooner
      Given the daemon is waiting for a long reply before it stops
      When it is asked to stop again
      Then it stops in less than half a minute, although the reply isn't finished

  Rule: A health check tells whether the daemon is answering

    Scenario: Anyone can ask whether the daemon is up
      Given the daemon is running
      When someone who isn't signed in asks for "/api/health"
      Then the answer is that the daemon is up, and nothing else

    Scenario: A daemon that is still starting isn't healthy yet
      Given the daemon is still starting
      When someone asks for "/api/health"
      Then the answer is that the daemon is not ready

    Scenario: In its container, a daemon that stops answering is killed
      Given Shore runs in its container
      And the daemon has answered a health check
      When it doesn't answer the next five health checks
      Then the daemon is killed, so that the container starts again

    Scenario: In its container, a daemon that is slow to start is left alone
      Given Shore runs in its container
      And the daemon has never answered a health check
      When it doesn't answer the next five health checks
      Then the daemon is left running
