Feature: Claude Code
  The provider claude_agent, called "Claude Subscription" in the web client, runs
  Claude Code, Anthropic's own program, once for each reply. Claude Code calls
  the model, and a Claude plan pays for it instead of an API key.

  Background:
    Given the character "ada"
    And ada's model is on claude_agent

  Rule: Shore runs the version of Claude Code that it was built with

    Scenario: Claude Code is downloaded when it is first needed
      Given Shore has no copy yet of the Claude Code that it was built with
      When the user sends a message
      Then Shore downloads that version, and ada replies
      And the copy is kept for later replies
      And any other version that Shore had downloaded is deleted

    Scenario Outline: A download of Claude Code that goes wrong isn't used
      Given Shore has no copy yet of the Claude Code that it was built with
      And the download <fault>
      When the user sends a message
      Then the reply fails, and the user is told why and that SHORE_CLAUDE_PATH can name another copy
      And the next message starts the download again

      Examples:
        | fault                      |
        | is refused                 |
        | doesn't match its checksum |

    Scenario Outline: SHORE_CLAUDE_PATH names the Claude Code to run
      Given the daemon's environment has SHORE_CLAUDE_PATH set to "<path>"
      When the user sends a message
      Then <outcome>

      Examples:
        | path               | outcome                                                              |
        | /opt/claude/claude | the copy at that path runs the reply                                 |
        | claude             | the reply fails, and the user is told that the path must be absolute |

  Rule: The model gets what Shore sends, and nothing of Claude Code's own

    Scenario: The user's own setup of Claude Code plays no part
      Given the user has settings, skills and MCP servers of their own for Claude Code
      And ada's workspace has the file "CLAUDE.md"
      When the user sends a message
      Then ada has none of those skills and tools, and the settings don't apply to it
      And the model isn't sent the file

    Scenario: What Claude Code adds to a message is taken out
      When the user sends a message
      Then the model is sent ada's system prompt, after one line that says it is a Claude agent
      And it isn't sent the account's email address, the date and the workspace's path that Claude Code adds

    Scenario: What was taken out can be looked up
      Given Shore took something that Claude Code had added out of call 42
      When the user runs "shore trace calls 42 --wire"
      Then the command shows what was taken out

    Scenario: The daemon's own API key isn't used on Claude Code
      Given the daemon's environment has ANTHROPIC_API_KEY
      When the user sends a message
      Then the reply is made with the Claude login in use, and not with the key

    Scenario: A key that ada's commands get isn't used on Claude Code
      Given ada's config passes the daemon's ANTHROPIC_API_KEY on to ada's commands
      When the user sends a message
      Then the reply is made with the Claude login in use, and not with the key

    Scenario: Shore's tools keep their names on Claude Code
      Given ada has the tools of an MCP server
      When the user sends a message
      Then the model is offered each of them under the name it has in Shore, without a prefix of Claude Code's

  Rule: A reply that Claude Code can't go on with ends there

    Scenario: The model's safeguards stop a reply on Claude Code
      When the model's safeguards object to a reply of ada's
      Then the reply fails, and the user is told the reason that came with that
      And no model is asked again for that reply

    Scenario: Claude Code shortens the thread by itself
      When Claude Code shortens the thread in the middle of a reply
      Then the reply fails, because the model no longer has the thread as Shore has it

    Scenario: The user stops a reply while Claude Code runs a command
      Given ada is running a command in a reply
      When the user stops the reply
      Then the command is stopped, with the programs that it started
      And the command is shown as one that failed

  Rule: When Claude Code starts a reply over, the first attempt is dropped

    Scenario: Claude Code has the model write a reply again
      Given ada has written "Water the" in a reply
      When Claude Code gives up that attempt and has the model write the reply again
      Then the reply has only what the model wrote the second time
