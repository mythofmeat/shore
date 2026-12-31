Feature: Changing the config while Shore runs
  Shore watches its config folder and takes up what changes there, so most
  changes need no restart. A reload is Shore reading its whole config again,
  which "shore config reload" also asks for.

  Background:
    Given the character "ada"

  Rule: A saved change is taken up without a restart

    Scenario Outline: A file that Shore watches is saved
      Given Shore is running
      When the user saves a change to <file>
      Then Shore reads its config again within a few seconds

      Examples:
        | file                                   |
        | "config.toml"                          |
        | another TOML file in the config folder |
        | a TOML file in "conf.d"                |
        | ".env"                                 |
        | "characters/ada/config.toml"           |
        | "characters/ada/character.md"          |

    Scenario: Several files saved in a row are taken up together
      Given Shore is running
      When the user saves three config files within half a second
      Then Shore reads its config again once

    Scenario: A new character folder is a new character
      Given Shore is running
      When the user makes the folder "characters/bea"
      Then the user can talk to bea without a restart

    Scenario: Work in a character's workspace reloads nothing
      Given ada's workspace is in the config folder
      When ada saves a file in its workspace
      Then Shore doesn't read its config again

  Rule: Connected clients and MCP servers follow the new config

    Scenario: A client that shows a conversation
      Given a client shows ada's thread "Garden"
      When Shore has taken up a changed config
      Then the client is sent the thread again, with the settings that count now

    Scenario Outline: MCP servers are only disturbed when their own settings change
      Given the MCP server "house" is connected
      When the user changes "<setting>"
      Then <connection>

      Examples:
        | setting       | connection                                      |
        | mcp.house.url | Shore connects to the server at its new address |
        | chat.model    | the connection to the server stays as it is     |

    Scenario: No MCP server can be reached with the new settings
      Given the MCP server "house" is connected, and is the only one
      When the user changes "mcp.house.url" to an address where nothing answers
      Then ada keeps the tools of "house", over the connection that was there

  Rule: A config that can't be loaded changes nothing

    Scenario Outline: The user saves a mistake
      Given Shore is running
      When the user saves a mistake in <file>
      Then Shore goes on with the config it had
      And every connected client is told <what>

      Examples:
        | file             | what                                       |
        | "config.toml"    | which file it is and what is wrong         |
        | ada's own config | that it is ada's config, and what is wrong |

    Scenario: The environment waits for a config that loads
      Given ada's own config has a mistake in it
      When the user saves a new API key in ".env"
      Then Shore goes on with the key it had

    Scenario: A config with a mistake is refused
      Given "config.toml" has a mistake in it
      When the user runs "shore config reload"
      Then the command fails and says what is wrong
      And nothing changes

  Rule: Settings of the daemon itself wait for a restart

    Scenario: A change under "[daemon]"
      Given Shore is running
      When the user saves a new "daemon.shutdown_grace" and a new "tools.timeout"
      Then the new "tools.timeout" counts at once
      And the log says that "[daemon]" needs a restart

  Rule: "shore config reload" can also take up the prompt files that were edited

    Background:
      Given the system prompt of ada's thread has the file "SOUL.md" as it was when the prompt was made
      And "SOUL.md" was edited since

    Scenario: On a terminal the user is asked first
      When the user runs "shore config reload" on a terminal
      Then they are told that "SOUL.md" was edited, and that using it now costs the prompt cache
      And it is used at once only if they answer yes

    Scenario: A script has to say so
      When a script runs "shore config reload"
      Then the config is read again, but the edit of "SOUL.md" isn't used yet
      And the command names the file and says that "--yes" uses it
