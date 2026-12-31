Feature: The tools a character has
  A character has only the tools its config turns on: bash, read, and tools
  from MCP servers, which are outside programs that offer tools. A model can ask
  for any tool, but only a call of a tool the character has, with arguments the
  tool takes, is run.

  Background:
    Given the character "ada"

  Rule: A character has only the tools its config turns on

    Scenario Outline: The config names the tools, one by one or by pattern
      Given the config has:
        """
        [tools]
        enabled = <enabled>
        """
      When the user sends a message
      Then the model is offered <tools>

      Examples:
        | enabled            | tools                                 |
        | []                 | no tools                              |
        | ["read"]           | read                                  |
        | ["*"]              | bash, read and every MCP tool ada has |
        | ["mcp__garden__*"] | the tools of the MCP server "garden"  |

    Scenario: A new installation turns on bash and read
      Given Shore has just made its first config
      When the user sends a message
      Then the model is offered bash and read

    Scenario: A character's own config chooses its tools
      Given the config turns on bash and read
      And ada's own config has:
        """
        [tools]
        enabled = ["read"]
        """
      When the user sends a message to ada
      Then the model is offered read, and not bash

    Scenario: A tool the character doesn't have is not run
      Given ada has only the read tool
      When the model calls bash
      Then nothing is run
      And the model is told that the tool isn't available

  Rule: A call with arguments the tool can't take is refused before the tool runs

    Scenario Outline: The model is told what is wrong with the arguments
      When the model calls read <how>
      Then the tool isn't run
      And the model is told that <problem>

      Examples:
        | how                                | problem                               |
        | without a path                     | the path is missing                   |
        | with a word for the first line     | the first line must be a whole number |
        | asking for 3,000 lines             | it can ask for at most 2,000 lines    |
        | with an argument read doesn't have | read has no such argument             |

    Scenario: Every problem is named at once
      When the model calls read with no path, asking for 3,000 lines
      Then the model is told of both

    Scenario: Arguments that were cut off are refused
      When the model calls read with arguments that stop part way
      Then the tool isn't run
      And the model is told why they couldn't be read, and how many characters arrived

  Rule: The user can run a tool by hand as the character

    Scenario: A tool runs for real and shows what it answers
      When the user runs "shore debug tool bash 'command=ls garden'"
      Then ada's workspace folder "garden" is listed
      And the command says whether the tool failed, how long it took and how many characters it answered

    Scenario: A tool the character doesn't have still runs by hand
      Given ada has only the read tool
      When the user runs "shore debug tool bash command=pwd"
      Then the command prints the path of ada's workspace
      And it says that the model can't use bash with ada

    Scenario: A tool Shore doesn't have is refused by name
      When the user runs "shore debug tool shovel"
      Then the command fails and says which built-in tools there are
