Feature: Whose bash runs a character's commands
  Claude Code and agy are programs that run a model with a bash and a file reader
  of their own. A character whose model is on one of them runs its commands in
  that program's bash, unless the provider is told to use Shore's. With every
  other provider, Shore's bash runs them.

  Background:
    Given the character "ada"
    And ada has the bash tool

  Rule: Claude Code and agy run bash themselves unless told to use Shore's

    Scenario Outline: Whose bash runs depends on the provider and its setting
      Given ada's model is on a provider of the kind <provider>
      And the provider's shore_bash setting is <setting>
      When ada runs a command
      Then <bash> runs it in ada's workspace

      Examples:
        | provider     | setting | bash                   |
        | claude_agent | not set | Claude Code's own bash |
        | claude_agent | true    | Shore's bash           |
        | agy          | not set | agy's own bash         |
        | agy          | true    | Shore's bash           |

    Scenario: A provider with no bash of its own can't be given the setting
      Given the provider "local" is of the kind openai
      When the user runs "shore provider set local --shore-bash"
      Then the command fails and says that "local" always uses Shore's bash
      And nothing changes

  Rule: A command gets the same from Shore whichever bash runs it

    Background:
      Given ada's model is on a provider that runs bash itself

    Scenario Outline: The program's own bash knows the character
      When ada <does something in a command>
      Then <what follows>

      Examples:
        | does something in a command         | what follows                                |
        | commits a file with git             | the commit's author is "ada"                |
        | runs "shore self project list"      | ada's projects are listed                   |
        | searches the file $SHORE_CHAT_LOGS  | what was just said in the thread is in it   |
        | changes a file of its system prompt | the file is reloaded, and the model is told |

    Scenario: The program's own bash runs as the character's user
      Given ada's tools run as the user "garden"
      When ada runs "id -un"
      Then the result is "garden"

    Scenario: The time limit for bash holds whichever bash runs
      Given the config has:
        """
        [tools.bash]
        timeout = "90s"
        """
      When ada runs a command that takes 5 minutes
      Then the command is stopped after 90 seconds

    Scenario: The model learns of the chat logs and shore self from whichever bash it has
      When the user turns on "Use Shore's bash" for the provider
      Then the model is told of them in the description of Shore's bash, and no longer in the system prompt
